use super::mixer::{StreamRing, Track, TrackFrames};
use std::fs::File;
use std::io::{Cursor, ErrorKind};
use std::path::PathBuf;
use std::sync::Arc;
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{Decoder, DecoderOptions},
    errors::Error,
    formats::{FormatOptions, FormatReader, SeekMode, SeekTo},
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
    units::Time,
};

const STREAM_THRESHOLD_FRAMES: u64 = 480_000; // ~10s @ 48kHz
const MAX_MEM_FRAMES: usize = 16_000_000;

fn push_packet_samples(
    buf: symphonia::core::audio::AudioBufferRef<'_>,
    expected_rate: &mut u32,
    sample_buf: &mut Option<SampleBuffer<f32>>,
    out: &mut Vec<[f32; 2]>,
    power: &mut f64,
    skip_frames: &mut u64,
) -> Option<()> {
    let spec = *buf.spec();
    let ch = spec.channels.count();
    if !(1..=2).contains(&ch)
        || !(8000..=192000).contains(&spec.rate)
        || (*expected_rate != 0 && *expected_rate != spec.rate)
    {
        return None;
    }
    *expected_rate = spec.rate;
    let need_cap = buf.capacity() as u64;
    let sb = match sample_buf {
        Some(existing) if (existing.capacity() as u64) >= need_cap * ch as u64 => {
            existing.clear();
            existing
        }
        slot => {
            *slot = Some(SampleBuffer::<f32>::new(need_cap, spec));
            slot.as_mut().unwrap()
        }
    };
    sb.copy_interleaved_ref(buf);
    for f in sb.samples().chunks_exact(ch) {
        if *skip_frames > 0 {
            *skip_frames -= 1;
            continue;
        }
        let (a, b) = (f[0], f[ch - 1]);
        if !a.is_finite() || !b.is_finite() {
            return None;
        }
        *power += (a * a + b * b) as f64;
        out.push([a, b]);
    }
    Some(())
}

pub(super) fn decode(id: u64, bytes: Vec<u8>) -> Option<Track> {
    decode_media(id, Box::new(Cursor::new(bytes)), Hint::new())
}

pub(super) fn decode_file(id: u64, path: PathBuf) -> Option<Track> {
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let file = File::open(&path).ok()?;
    decode_media(id, Box::new(file), hint)
}

fn decode_media(id: u64, source: Box<dyn MediaSource>, hint: Hint) -> Option<Track> {
    let input = MediaSourceStream::new(source, Default::default());
    let opts = FormatOptions {
        enable_gapless: true,
        ..Default::default()
    };
    let mut reader = symphonia::default::get_probe()
        .format(&hint, input, &opts, &MetadataOptions::default())
        .ok()?
        .format;
    let track = reader.default_track()?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .ok()?;

    let declared_frames = params.n_frames;
    let declared_rate = params.sample_rate;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    // Stream long tracks through a bounded ring buffer (~1.5-3 MiB RAM) for instant startup
    // and unlimited Hi-Res duration, while keeping short/headerless tracks in compact Vecs.
    if let (Some(total_u64), Some(sr)) = (declared_frames, declared_rate) {
        if total_u64 > STREAM_THRESHOLD_FRAMES && (8000..=192000).contains(&sr) {
            let cap = ((sr as usize) * 4).clamp(65_536, 384_000);
            let preroll_target = ((sr as usize) * 3 / 2).min(cap / 2);
            let mut rate = sr;
            let mut power = 0f64;
            let mut preroll = Vec::with_capacity(preroll_target + 4096);
            let mut reached_eof = false;
            let mut skip = 0u64;

            while preroll.len() < preroll_target {
                let packet = match reader.next_packet() {
                    Ok(p) => p,
                    Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => {
                        reached_eof = true;
                        break;
                    }
                    _ => return None,
                };
                if packet.track_id() != track_id {
                    continue;
                }
                let buf = decoder.decode(&packet).ok()?;
                push_packet_samples(buf, &mut rate, &mut sample_buf, &mut preroll, &mut power, &mut skip)?;
            }
            if preroll.is_empty() {
                return None;
            }
            let rms = (power / (preroll.len() * 2) as f64).sqrt();
            let gain = (0.126 / rms.max(0.001)).clamp(0.25, 2.0) as f32;
            let total_frames = if reached_eof {
                preroll.len()
            } else {
                total_u64 as usize
            };

            let mut ring_buf = vec![[0.0f32; 2]; cap];
            let initial_len = preroll.len().min(cap);
            ring_buf[..initial_len].copy_from_slice(&preroll[..initial_len]);
            let overflow = if preroll.len() > cap {
                preroll[cap..].to_vec()
            } else {
                Vec::new()
            };

            let shared = Arc::new(StreamRing::new(ring_buf, initial_len, total_frames, reached_eof));
            if !reached_eof {
                let worker_shared = shared.clone();
                let _ = std::thread::Builder::new()
                    .name("audio-decode".into())
                    .spawn(move || {
                        stream_worker(
                            reader,
                            decoder,
                            track_id,
                            rate,
                            sample_buf,
                            overflow,
                            worker_shared,
                        );
                    });
            }
            return Some(Track {
                id,
                frames: TrackFrames::Stream(shared),
                pos: 0.0,
                rate: rate as f64,
                gain,
            });
        }
    }

    // Fast in-memory path for short tracks (<10s) or formats without header n_frames
    let init_cap = declared_frames
        .map(|n| (n as usize).min(MAX_MEM_FRAMES))
        .unwrap_or(65_536);
    let mut frames = Vec::with_capacity(init_cap);
    let mut rate = 0u32;
    let mut power = 0f64;
    let mut skip = 0u64;
    loop {
        let packet = match reader.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            _ => return None,
        };
        if packet.track_id() != track_id {
            continue;
        }
        let buf = decoder.decode(&packet).ok()?;
        if frames.len() + buf.frames() > MAX_MEM_FRAMES {
            return None;
        }
        push_packet_samples(buf, &mut rate, &mut sample_buf, &mut frames, &mut power, &mut skip)?;
    }
    if frames.is_empty() {
        return None;
    }
    let rms = (power / (frames.len() * 2) as f64).sqrt();
    let gain = (0.126 / rms.max(0.001)).clamp(0.25, 2.0) as f32;
    Some(Track {
        id,
        frames: TrackFrames::Memory(frames),
        rate: rate as f64,
        pos: 0.,
        gain,
    })
}

fn stream_worker(
    mut reader: Box<dyn FormatReader>,
    mut decoder: Box<dyn Decoder>,
    track_id: u32,
    mut rate: u32,
    mut sample_buf: Option<SampleBuffer<f32>>,
    mut pending: Vec<[f32; 2]>,
    shared: Arc<StreamRing>,
) {
    let mut scratch = Vec::with_capacity(8192);
    let mut pending_offset = 0usize;
    let mut eof = false;

    loop {
        let seek_target = {
            let mut st = shared.state.lock();
            loop {
                if st.stop {
                    return;
                }
                if let Some(target) = st.seek_req.take() {
                    st.head = 0;
                    st.len = 0;
                    st.base_frame = target;
                    st.eof = false;
                    st.seeking = true;
                    break Some(target);
                }
                let free = st.cap.saturating_sub(st.len);
                if !eof && free >= 4096 {
                    break None;
                }
                shared.cv.wait(&mut st);
            }
        };

        if let Some(target) = seek_target {
            pending.clear();
            pending_offset = 0;
            eof = false;
            let seek_res = reader.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: Time::from(target as f64 / rate as f64),
                    track_id: Some(track_id),
                },
            );
            decoder.reset();
            let mut skip = match seek_res {
                Ok(seeked) => seeked.required_ts.saturating_sub(seeked.actual_ts),
                Err(_) => {
                    // Format doesn't support seeking; mark EOF cleanly
                    let mut st = shared.state.lock();
                    st.seeking = false;
                    st.eof = true;
                    eof = true;
                    continue;
                }
            };
            // Decode until we skip past any pre-target frame and have at least one chunk
            let mut power = 0f64;
            scratch.clear();
            while scratch.is_empty() {
                match reader.next_packet() {
                    Ok(packet) => {
                        if packet.track_id() != track_id {
                            continue;
                        }
                        if let Ok(buf) = decoder.decode(&packet) {
                            let _ = push_packet_samples(
                                buf,
                                &mut rate,
                                &mut sample_buf,
                                &mut scratch,
                                &mut power,
                                &mut skip,
                            );
                        }
                    }
                    Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => {
                        eof = true;
                        break;
                    }
                    Err(_) => {
                        eof = true;
                        break;
                    }
                }
            }
            let mut st = shared.state.lock();
            if st.seek_req.is_some() || st.stop {
                continue;
            }
            st.seeking = false;
            let pushed = st.push_slice(&scratch);
            if pushed < scratch.len() {
                pending.extend_from_slice(&scratch[pushed..]);
            }
            if eof && pending.is_empty() {
                st.eof = true;
                st.total_frames = st.base_frame + st.len;
            }
            continue;
        }

        // Flush any leftover decoded samples first
        if pending_offset < pending.len() {
            let mut st = shared.state.lock();
            if st.stop {
                return;
            }
            if st.seek_req.is_some() {
                continue;
            }
            let pushed = st.push_slice(&pending[pending_offset..]);
            pending_offset += pushed;
            if pending_offset >= pending.len() {
                pending.clear();
                pending_offset = 0;
            }
            continue;
        }

        // Decode next packet completely outside the ring lock
        scratch.clear();
        let mut power = 0f64;
        let mut skip = 0u64;
        match reader.next_packet() {
            Ok(packet) => {
                if packet.track_id() != track_id {
                    continue;
                }
                match decoder.decode(&packet) {
                    Ok(buf) => {
                        if push_packet_samples(
                            buf,
                            &mut rate,
                            &mut sample_buf,
                            &mut scratch,
                            &mut power,
                            &mut skip,
                        )
                        .is_none()
                        {
                            eof = true;
                        }
                    }
                    Err(Error::DecodeError(_)) => continue,
                    Err(_) => eof = true,
                }
            }
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => {
                eof = true;
            }
            Err(_) => {
                eof = true;
            }
        }

        let mut st = shared.state.lock();
        if st.stop {
            return;
        }
        if st.seek_req.is_some() {
            continue;
        }
        if !scratch.is_empty() {
            let pushed = st.push_slice(&scratch);
            if pushed < scratch.len() {
                pending.clear();
                pending.extend_from_slice(&scratch[pushed..]);
                pending_offset = 0;
            }
        }
        if eof && pending.is_empty() {
            st.eof = true;
            st.total_frames = st.base_frame + st.len;
        }
    }
}

#[test]
fn reads_stereo_duration() {
    let mut wave = b"RIFF".to_vec();
    wave.extend(32036u32.to_le_bytes());
    wave.extend(b"WAVEfmt ");
    for n in [16u32, 0x20001, 8000, 32000, 0x100004] {
        wave.extend(n.to_le_bytes())
    }
    wave.extend(b"data");
    wave.extend(32000u32.to_le_bytes());
    wave.resize(32044, 0);
    assert_eq!(decode(1, wave).unwrap().duration(), 1.);
    assert!(decode(2, vec![0; 10]).is_none());
}

#[test]
fn streaming_ring_decodes_and_seeks_long_track() {
    // 12 seconds @ 48kHz stereo = 576,000 frames (> STREAM_THRESHOLD_FRAMES)
    let frames = 576_000u32;
    let data_bytes = frames * 4; // 16-bit stereo = 4 bytes/frame
    let mut wave = Vec::with_capacity(44 + data_bytes as usize);
    wave.extend_from_slice(b"RIFF");
    wave.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    wave.extend_from_slice(b"WAVEfmt ");
    wave.extend_from_slice(&16u32.to_le_bytes());
    wave.extend_from_slice(&0x0002_0001u32.to_le_bytes()); // PCM, 2 ch
    wave.extend_from_slice(&48_000u32.to_le_bytes());
    wave.extend_from_slice(&(48_000u32 * 4).to_le_bytes());
    wave.extend_from_slice(&0x0010_0004u32.to_le_bytes()); // blockAlign=4, bits=16
    wave.extend_from_slice(b"data");
    wave.extend_from_slice(&data_bytes.to_le_bytes());
    wave.resize(44 + data_bytes as usize, 0);
    // Write a known non-zero sample at 6.0 seconds (frame 288,000)
    let off = 44 + 288_000 * 4;
    let val: i16 = 16384; // ~0.5
    wave[off..off + 2].copy_from_slice(&val.to_le_bytes());
    wave[off + 2..off + 4].copy_from_slice(&val.to_le_bytes());

    let mut track = decode(99, wave).expect("streaming decode");
    assert!(matches!(track.frames, TrackFrames::Stream(_)));
    assert!((track.duration() - 12.0).abs() < 0.001);
    track.seek(6.0);
    // Wait briefly for worker thread to fulfill seek
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut sample = [0.0f32; 2];
    while std::time::Instant::now() < deadline {
        let s = track.frame(1.0 / 48_000.0, false);
        if s[0].abs() > 0.1 {
            sample = s;
            break;
        }
        if track.pos > 288_000.0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    assert!((sample[0] - 0.5).abs() < 0.02, "got {:?}", sample);
}
