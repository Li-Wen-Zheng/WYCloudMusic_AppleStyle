// Stereo peaking EQ & block-optimized Mixer supporting both in-memory and streaming tracks.
use parking_lot::{Condvar, Mutex};
use std::sync::Arc;

#[derive(Default, Clone, Copy)]
struct Band {
    c: [f32; 5],
    z: [[f32; 2]; 2],
}
impl Band {
    fn configure(&mut self, hz: f32, db: f32, rate: f32) {
        let a = 10f32.powf(db / 40.);
        let w = std::f32::consts::TAU * hz.min(rate * 0.44) / rate;
        let alpha = w.sin() / 2.;
        let d = 1. + alpha / a;
        let b = -2. * w.cos() / d;
        self.c = [
            (1. + alpha * a) / d,
            b,
            (1. - alpha * a) / d,
            b,
            (1. - alpha / a) / d,
        ];
    }
    #[inline(always)]
    fn process(&mut self, frame: &mut [f32; 2]) {
        let [b0, b1, b2, a1, a2] = self.c;
        let x0 = frame[0];
        let y0 = x0 * b0 + self.z[0][0];
        self.z[0][0] = x0 * b1 - y0 * a1 + self.z[0][1];
        self.z[0][1] = x0 * b2 - y0 * a2;
        frame[0] = y0;

        let x1 = frame[1];
        let y1 = x1 * b0 + self.z[1][0];
        self.z[1][0] = x1 * b1 - y1 * a1 + self.z[1][1];
        self.z[1][1] = x1 * b2 - y1 * a2;
        frame[1] = y1;
    }
}

pub(super) struct RingState {
    pub frames: Vec<[f32; 2]>,
    pub cap: usize,
    pub head: usize,
    pub len: usize,
    pub base_frame: usize,
    pub total_frames: usize,
    pub eof: bool,
    pub seeking: bool,
    pub seek_req: Option<usize>,
    pub stop: bool,
}

impl RingState {
    pub fn push_slice(&mut self, src: &[[f32; 2]]) -> usize {
        let free = self.cap.saturating_sub(self.len);
        let n = src.len().min(free);
        if n == 0 {
            return 0;
        }
        let tail = (self.head + self.len) % self.cap;
        let first = n.min(self.cap - tail);
        self.frames[tail..tail + first].copy_from_slice(&src[..first]);
        if first < n {
            self.frames[..n - first].copy_from_slice(&src[first..n]);
        }
        self.len += n;
        n
    }
}

pub(super) struct StreamRing {
    pub state: Mutex<RingState>,
    pub cv: Condvar,
}

impl StreamRing {
    pub fn new(
        frames: Vec<[f32; 2]>,
        len: usize,
        total_frames: usize,
        eof: bool,
    ) -> Self {
        let cap = frames.len();
        Self {
            state: Mutex::new(RingState {
                frames,
                cap,
                head: 0,
                len,
                base_frame: 0,
                total_frames,
                eof,
                seeking: false,
                seek_req: None,
                stop: false,
            }),
            cv: Condvar::new(),
        }
    }
}

impl Drop for StreamRing {
    fn drop(&mut self) {
        let mut st = self.state.lock();
        st.stop = true;
        self.cv.notify_all();
    }
}

pub(super) enum TrackFrames {
    Memory(Vec<[f32; 2]>),
    Stream(Arc<StreamRing>),
}

pub(super) struct Track {
    pub id: u64,
    pub frames: TrackFrames,
    pub pos: f64,
    pub rate: f64,
    pub gain: f32,
}

impl Track {
    pub fn total_frames(&self) -> usize {
        match &self.frames {
            TrackFrames::Memory(v) => v.len(),
            TrackFrames::Stream(s) => s.state.lock().total_frames,
        }
    }
    pub fn duration(&self) -> f64 {
        self.total_frames() as f64 / self.rate
    }
    pub fn time(&self) -> f64 {
        self.pos / self.rate
    }
    pub fn seek(&mut self, time: f64) {
        match &self.frames {
            TrackFrames::Memory(v) => {
                self.pos = (time * self.rate).clamp(0., v.len() as f64);
            }
            TrackFrames::Stream(s) => {
                let mut st = s.state.lock();
                let target_f = (time * self.rate).clamp(0., st.total_frames as f64);
                let target = target_f as usize;
                self.pos = target_f;
                // Reuse already-buffered frames if target lies inside the ring window
                if target >= st.base_frame && target < st.base_frame + st.len && st.seek_req.is_none() && !st.seeking {
                    return;
                }
                st.seek_req = Some(target);
                st.head = 0;
                st.len = 0;
                st.base_frame = target;
                st.eof = false;
                st.seeking = true;
                s.cv.notify_one();
            }
        }
    }
    pub fn done(&self) -> bool {
        match &self.frames {
            TrackFrames::Memory(v) => self.pos >= v.len() as f64,
            TrackFrames::Stream(s) => {
                let st = s.state.lock();
                !st.seeking && st.seek_req.is_none() && st.eof && self.pos >= st.total_frames as f64
            }
        }
    }
    #[inline]
    pub(super) fn frame(&mut self, step: f64, normalize: bool) -> [f32; 2] {
        let gain = if normalize { self.gain } else { 1. };
        match &self.frames {
            TrackFrames::Memory(v) => {
                let i = self.pos as usize;
                let Some(a) = v.get(i) else {
                    return [0.; 2];
                };
                let b = v.get(i + 1).unwrap_or(a);
                let frac = self.pos.fract() as f32;
                self.pos += step * self.rate;
                [
                    (a[0] + (b[0] - a[0]) * frac) * gain,
                    (a[1] + (b[1] - a[1]) * frac) * gain,
                ]
            }
            TrackFrames::Stream(s) => {
                let Some(mut st) = s.state.try_lock() else {
                    return [0.; 2];
                };
                let i = self.pos as usize;
                if st.seeking || st.seek_req.is_some() {
                    return [0.; 2];
                }
                if i < st.base_frame {
                    // Request seek back if playhead somehow fell behind base_frame
                    st.seek_req = Some(i);
                    st.head = 0;
                    st.len = 0;
                    st.base_frame = i;
                    st.eof = false;
                    st.seeking = true;
                    s.cv.notify_one();
                    return [0.; 2];
                }
                let rel = i - st.base_frame;
                if rel >= st.len {
                    if st.eof {
                        self.pos = st.total_frames as f64;
                    } else {
                        s.cv.notify_one();
                    }
                    return [0.; 2];
                }
                let a = st.frames[(st.head + rel) % st.cap];
                let b = if rel + 1 < st.len {
                    st.frames[(st.head + rel + 1) % st.cap]
                } else {
                    a
                };
                let frac = self.pos.fract() as f32;
                self.pos += step * self.rate;
                // Reclaim consumed frames once past a small safety margin
                let new_i = self.pos as usize;
                if new_i > st.base_frame + 1024 {
                    let drop_n = (new_i - st.base_frame - 512).min(st.len);
                    st.head = (st.head + drop_n) % st.cap;
                    st.len -= drop_n;
                    st.base_frame += drop_n;
                    if st.cap - st.len >= 4096 {
                        s.cv.notify_one();
                    }
                }
                [
                    (a[0] + (b[0] - a[0]) * frac) * gain,
                    (a[1] + (b[1] - a[1]) * frac) * gain,
                ]
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Mixer {
    pub current: Option<Track>,
    pub next: Option<Track>,
    pub retired: Option<Track>,
    pub rate: f64,
    pub speed: f64,
    pub overlap: f64,
    pub playing: bool,
    pub volume: f32,
    pub smooth: bool,
    pub normalize: bool,
    pub level: f32,
    bands: [Band; 5],
    equalize: bool,
}

impl Mixer {
    pub fn eq(&mut self, values: [f32; 5]) {
        self.equalize = values.iter().any(|x| *x != 0.);
        for ((band, db), hz) in self
            .bands
            .iter_mut()
            .zip(values)
            .zip([60., 250., 1000., 4000., 12000.])
        {
            band.configure(hz, db, self.rate.max(8000.) as f32);
        }
    }

    // Hoist per-buffer constants outside the inner sample loop for low-CPU WASAPI rendering.
    // Returns true if the current track transitioned (auto-switched to next or reached end).
    pub fn render_samples<T: cpal::SizedSample + cpal::FromSample<f32>>(
        &mut self,
        samples: &mut [T],
        channels: usize,
    ) -> bool {
        let mut transitioned = false;
        let target = if self.playing { self.volume } else { 0. };
        let step_lvl = 1. / (self.rate.max(1.0) as f32 * 0.12);
        let dt = self.speed / self.rate.max(1.0);
        let smooth = self.smooth;
        let normalize = self.normalize;
        let equalize = self.equalize;
        let overlap_scaled = self.overlap * self.speed;

        if !self.playing && self.level <= 0. {
            samples.fill_with(|| T::from_sample(0.));
            return false;
        }

        for chunk in samples.chunks_exact_mut(channels) {
            self.level = if smooth {
                self.level + (target - self.level).clamp(-step_lvl, step_lvl)
            } else {
                target
            };
            let out = if !self.playing && self.level <= 0. {
                [0.; 2]
            } else {
                if self.current.as_ref().is_some_and(Track::done) && self.next.is_some() {
                    self.retired = self.current.take();
                    self.current = self.next.take();
                    transitioned = true;
                }
                if let Some(t) = self.current.as_mut() {
                    if t.done() {
                        self.playing = false;
                        transitioned = true;
                        [0.; 2]
                    } else {
                        let t_dur = t.duration();
                        let left = t_dur - t.time();
                        let mut frame = t.frame(dt, normalize);
                        if let Some(n) = self.next.as_mut() {
                            let fade = overlap_scaled.min(t_dur * 0.5).min(n.duration() * 0.5);
                            if fade > 0. && left <= fade {
                                let mix = (left / fade) as f32;
                                let next = n.frame(dt, normalize);
                                frame[0] = frame[0] * mix + next[0] * (1. - mix);
                                frame[1] = frame[1] * mix + next[1] * (1. - mix);
                            }
                        }
                        if equalize {
                            for band in &mut self.bands {
                                band.process(&mut frame);
                            }
                        }
                        let lvl = self.level;
                        [
                            (frame[0] * lvl).clamp(-1., 1.),
                            (frame[1] * lvl).clamp(-1., 1.),
                        ]
                    }
                } else {
                    [0.; 2]
                }
            };
            if channels == 1 {
                chunk[0] = T::from_sample((out[0] + out[1]) * 0.5);
            } else {
                chunk[0] = T::from_sample(out[0]);
                chunk[1] = T::from_sample(out[1]);
                for x in &mut chunk[2..] {
                    *x = T::from_sample(0.);
                }
            }
        }
        transitioned
    }

    // Swap on the exact output frame. Keep retired allocations for the control thread.
    #[cfg(test)]
    pub fn frame(&mut self) -> [f32; 2] {
        let mut out = [0.0f32; 2];
        self.render_samples(&mut out, 2);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn track(id: u64) -> Track {
        Track {
            id,
            frames: TrackFrames::Memory(vec![[id as f32 / 4.; 2]; 8]),
            pos: 0.,
            rate: 8.,
            gain: 0.5,
        }
    }
    fn mixer() -> Mixer {
        Mixer {
            current: Some(track(1)),
            next: Some(track(2)),
            playing: true,
            rate: 8.,
            speed: 1.,
            volume: 1.,
            ..Default::default()
        }
    }
    #[test]
    fn exact_boundary() {
        let mut m = mixer();
        for i in 0..16 {
            assert_eq!(m.frame()[0], if i < 8 { 0.25 } else { 0.5 });
        }
        assert_eq!(m.frame(), [0.; 2]);
    }
    #[test]
    fn overlap_consumes_intro_once() {
        let mut m = mixer();
        m.overlap = 0.5;
        for _ in 0..6 {
            m.frame();
        }
        assert_eq!(m.frame()[0], 0.375);
        m.frame();
        m.normalize = true;
        assert_eq!(m.frame()[0], 0.25);
        assert_eq!(m.current.as_ref().unwrap().pos, 5.);
        m.playing = false;
        assert_eq!(m.frame()[0], 0.);
    }
}
