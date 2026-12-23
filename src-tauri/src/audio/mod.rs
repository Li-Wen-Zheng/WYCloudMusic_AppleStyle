//! Optional shared-mode WASAPI renderer with streaming decode, zero lock-held
//! deallocations, and instant transition event push.
mod decode;
mod mixer;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use mixer::{Mixer, Track};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    LazyLock, OnceLock,
};

#[derive(Default)]
struct Engine {
    mixer: Mixer,
    pending: u64,
    ready: Option<Track>,
}

static ENGINE: LazyLock<Mutex<Engine>> = LazyLock::new(Default::default);
static PENDING_ID: AtomicU64 = AtomicU64::new(0);
static LOST: AtomicBool = AtomicBool::new(false);
static DECODING: Mutex<()> = Mutex::new(());
static NOTIFY_TX: OnceLock<crossbeam_channel::Sender<()>> = OnceLock::new();

pub fn set_notifier(tx: crossbeam_channel::Sender<()>) {
    let _ = NOTIFY_TX.set(tx);
}

pub fn is_pending(id: u64) -> bool {
    id != 0 && PENDING_ID.load(Ordering::Acquire) == id
}

pub fn is_native_playing() -> bool {
    let e = ENGINE.lock();
    e.mixer.playing && e.mixer.current.is_some()
}

fn finish_prepare(id: u64, track: Option<Track>) -> Value {
    let Some(track) = track else {
        return json!({"ok":false,"error":"格式或时长超出原生解码范围"});
    };
    let duration = track.duration();
    let old_ready;
    {
        let mut e = ENGINE.lock();
        if e.pending != id {
            drop(e);
            drop(track);
            return json!({"ok":false});
        }
        old_ready = e.ready.replace(track);
    }
    drop(old_ready);
    json!({"ok":true,"duration":duration})
}

pub fn prepare(id: u64, bytes: Vec<u8>) -> Value {
    let _worker = DECODING.lock();
    if !is_pending(id) {
        return json!({"ok":false});
    }
    let track = decode::decode(id, bytes);
    finish_prepare(id, track)
}

pub fn prepare_file(id: u64, path: PathBuf) -> Value {
    let _worker = DECODING.lock();
    if !is_pending(id) {
        return json!({"ok":false});
    }
    let track = decode::decode_file(id, path);
    finish_prepare(id, track)
}

fn output<T: cpal::SizedSample + cpal::FromSample<f32>>(
    dev: &cpal::Device,
    config: &cpal::StreamConfig,
) -> Option<cpal::Stream> {
    let channels = config.channels as usize;
    dev.build_output_stream(
        config,
        move |samples: &mut [T], _| {
            let Some(mut e) = ENGINE.try_lock() else {
                samples.fill_with(|| T::from_sample(0.));
                return;
            };
            let transitioned = e.mixer.render_samples(samples, channels);
            drop(e);
            if transitioned {
                if let Some(tx) = NOTIFY_TX.get() {
                    let _ = tx.try_send(());
                }
            }
        },
        |_| {
            LOST.store(true, Ordering::Release);
            if let Some(tx) = NOTIFY_TX.get() {
                let _ = tx.try_send(());
            }
        },
        None,
    )
    .ok()
}

fn open_device(name: &str) -> Option<(cpal::Stream, u32)> {
    let host = cpal::default_host();
    let dev = if name.is_empty() {
        host.default_output_device()?
    } else {
        host.output_devices()
            .ok()?
            .find(|d| d.name().ok().as_deref() == Some(name))?
    };
    let cfg = dev.default_output_config().ok()?;
    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => output::<f32>(&dev, &cfg.config()),
        cpal::SampleFormat::I16 => output::<i16>(&dev, &cfg.config()),
        cpal::SampleFormat::I32 => output::<i32>(&dev, &cfg.config()),
        _ => None,
    }?;
    Some((stream, cfg.sample_rate().0))
}

// CPAL streams are thread-affine. Serialize device changes on their owner.
type DeviceRequest = (Option<String>, crossbeam_channel::Sender<bool>);
static OUTPUT: LazyLock<crossbeam_channel::Sender<DeviceRequest>> = LazyLock::new(|| {
    let (tx, rx) = crossbeam_channel::unbounded::<DeviceRequest>();
    std::thread::spawn(move || {
        let mut active: Option<(String, cpal::Stream)> = None;
        for (device, reply) in rx {
            let ok = match device {
                None => {
                    active = None;
                    true
                }
                Some(name)
                    if active.as_ref().is_some_and(|x| x.0 == name)
                        && !LOST.load(Ordering::Acquire) =>
                {
                    true
                }
                Some(name) => {
                    if let Some((stream, rate)) = open_device(&name) {
                        if stream.play().is_ok() {
                            active = Some((name, stream));
                            ENGINE.lock().mixer.rate = rate as f64;
                            LOST.store(false, Ordering::Release);
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                }
            };
            let _ = reply.send(ok);
        }
    });
    tx
});

fn device(name: Option<String>) -> bool {
    let (tx, rx) = crossbeam_channel::bounded(1);
    OUTPUT.send((name, tx)).is_ok()
        && rx
            .recv_timeout(std::time::Duration::from_secs(4))
            .unwrap_or(false)
}

fn configure(m: &mut Mixer, v: &Value) {
    m.volume = v["volume"].as_f64().unwrap_or(0.).clamp(0., 1.) as f32;
    m.speed = v["speed"].as_f64().unwrap_or(1.).clamp(0.5, 2.);
    m.normalize = v["normalize"] == true;
    m.smooth = v["smooth"] == true;
    m.overlap = v["fade"].as_f64().unwrap_or(0.).clamp(0., 12.);
    m.eq(std::array::from_fn(|i| {
        v["eq"][i].as_f64().unwrap_or(0.).clamp(-12., 12.) as f32
    }));
}

pub fn command(req: &Value) -> Value {
    let action = req["action"].as_str().unwrap_or("");
    let id = req["id"].as_u64().unwrap_or(0);
    if action == "devices" {
        let names: Vec<_> = cpal::default_host()
            .output_devices()
            .into_iter()
            .flatten()
            .filter_map(|d| d.name().ok())
            .collect();
        return json!({"ok":true,"names":names});
    }
    if action == "clear" {
        PENDING_ID.store(0, Ordering::Release);
        let old = {
            let mut e = ENGINE.lock();
            std::mem::take(&mut *e)
        };
        drop(old);
        device(None);
        return json!({"ok":true});
    }
    if matches!(action, "start" | "device")
        && !device(Some(req["device"].as_str().unwrap_or("").into()))
    {
        return json!({"ok":false,"error":"无法打开所选音频设备"});
    }
    let mut e = ENGINE.lock();
    let fail = json!({"ok":false});
    match action {
        "reserve" => {
            PENDING_ID.store(id, Ordering::Release);
            e.pending = id;
            let obsolete = e.ready.take();
            drop(e);
            drop(obsolete);
        }
        "start" | "next" => {
            if !e.ready.as_ref().is_some_and(|t| t.id == id) {
                return fail;
            }
            let mut track = e.ready.take().unwrap();
            let m = &mut e.mixer;
            if action == "start" {
                track.seek(req["time"].as_f64().unwrap_or(0.));
                let obsolete = (m.current.replace(track), m.next.take(), m.retired.take());
                m.playing = req["playing"] == true;
                m.level = 0.;
                configure(m, req);
                drop(e);
                drop(obsolete);
            } else {
                if m.current.as_ref().map(|t| t.id) != req["after"].as_u64() {
                    drop(e);
                    drop(track);
                    return fail;
                }
                let obsolete = m.next.replace(track);
                drop(e);
                drop(obsolete);
            }
        }
        "cancel" => {
            PENDING_ID.store(0, Ordering::Release);
            e.pending = 0;
            let obsolete = (e.mixer.next.take(), e.ready.take());
            drop(e);
            drop(obsolete);
        }
        "settings" | "device" => configure(&mut e.mixer, req),
        "play" => e.mixer.playing = req["playing"] == true,
        "seek" => {
            if let Some(t) = &mut e.mixer.current {
                t.seek(req["time"].as_f64().unwrap_or(0.))
            }
            if let Some(t) = &mut e.mixer.next {
                t.seek(0.);
            }
            e.mixer.playing = req["playing"] == true;
        }
        "status" => {
            let retired = e.mixer.retired.take();
            let m = &mut e.mixer;
            if LOST.load(Ordering::Acquire) {
                drop(e);
                drop(retired);
                return json!({"ok":false,"error":"音频设备已断开"});
            }
            let Some(t) = &m.current else {
                drop(e);
                drop(retired);
                return fail;
            };
            let status = (
                t.id,
                t.time(),
                t.duration(),
                t.done() && m.next.is_none(),
                m.playing,
            );
            drop(e);
            drop(retired);
            return json!({"ok":true,"id":status.0,"time":status.1,"duration":status.2,"ended":status.3,"playing":status.4});
        }
        _ => return fail,
    }
    json!({"ok":true})
}
