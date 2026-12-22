//! Cache the exact bytes written to HTTP. Prefetch and playback share one load
//! per key, without holding the map lock during disk or network I/O.
use parking_lot::Mutex;
use serde_json::Value;
use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

pub type JsonBody = Arc<Vec<u8>>;
type Slot = Arc<OnceLock<(Instant, JsonBody)>>;

pub struct JsonCache<K> {
    slots: Mutex<HashMap<K, Slot>>,
    capacity: usize,
    ttl: Duration,
}

impl<K: Copy + Eq + Hash> JsonCache<K> {
    pub fn new(capacity: usize, ttl: Duration) -> Self {
        Self {
            slots: Mutex::new(HashMap::new()),
            capacity,
            ttl,
        }
    }

    pub fn clear(&self) {
        self.slots.lock().clear();
    }

    pub fn get_or_load(&self, key: K, load: impl FnOnce() -> Value) -> JsonBody {
        let slot = {
            let mut slots = self.slots.lock();
            if let Some((ts, bytes)) = slots.get(&key).and_then(|s| s.get()) {
                if ts.elapsed() < self.ttl {
                    return bytes.clone();
                }
                slots.remove(&key);
            }
            slots.entry(key).or_default().clone()
        };

        let mut loaded = false;
        let (_, bytes) = slot.get_or_init(|| {
            let body = serde_json::to_vec(&load()).expect("serialize JSON value");
            loaded = true;
            (Instant::now(), Arc::new(body))
        });
        if loaded {
            let mut slots = self.slots.lock();
            // A clear during the load may have detached this slot.
            if bytes.len() > 256 * 1024 && slots.get(&key).is_some_and(|s| Arc::ptr_eq(s, &slot)) {
                slots.remove(&key);
            }
            if slots.len() > self.capacity {
                let oldest = slots
                    .iter()
                    .filter_map(|(k, s)| s.get().map(|(ts, _)| (*k, *ts)))
                    .min_by_key(|(_, ts)| *ts);
                if let Some((k, _)) = oldest {
                    slots.remove(&k);
                }
            }
        }
        bytes.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Barrier,
    };

    #[test]
    fn one_load_for_simultaneous_readers() {
        let cache = JsonCache::new(2, Duration::from_secs(60));
        let loads = AtomicUsize::new(0);
        let start = Barrier::new(8);
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    start.wait();
                    let bytes = cache.get_or_load(1, || {
                        loads.fetch_add(1, Ordering::Relaxed);
                        std::thread::sleep(Duration::from_millis(10));
                        json!({"lines":["逐词", "abc"]})
                    });
                    assert_eq!(bytes.as_slice(), r#"{"lines":["逐词","abc"]}"#.as_bytes());
                });
            }
        });
        assert_eq!(loads.into_inner(), 1);
    }

    #[test]
    fn clear_during_load_does_not_repopulate_cache() {
        let cache = JsonCache::new(2, Duration::from_secs(60));
        cache.get_or_load(1, || {
            cache.clear();
            json!(1)
        });
        assert_eq!(cache.get_or_load(1, || json!(2)).as_slice(), b"2");
    }

    #[test]
    fn capacity_ttl_and_oversized_bodies() {
        let cache = JsonCache::new(1, Duration::from_secs(60));
        cache.get_or_load(1, || json!(1));
        cache.get_or_load(2, || json!(2));
        assert_eq!(cache.slots.lock().len(), 1);
        let large = cache.get_or_load(3, || json!("x".repeat(300_000)));
        assert_eq!(large.len(), 300_002);
        assert!(!cache.slots.lock().contains_key(&3));
        let expired = JsonCache::new(1, Duration::ZERO);
        expired.get_or_load(1, || json!(1));
        assert_eq!(expired.get_or_load(1, || json!(2)).as_slice(), b"2");
    }

    #[test]
    #[ignore = "release microbenchmark, excludes disk, HTTP transfer and browser parsing"]
    fn benchmark_lyrics_hit() {
        use std::hint::black_box;
        let lines: Vec<_> = (0..80)
            .map(|i| {
                let words: Vec<_> = (0..10)
                    .map(|w| {
                        let t = i as f64 * 3.0 + w as f64 * 0.25;
                        json!({"t":"音","s":t,"e":t+0.25})
                    })
                    .collect();
                json!({"start":i*3,"end":i*3+3,"text":"音".repeat(10),"trans":"","words":words})
            })
            .collect();
        let data = json!({"ok":true,"source":"YRC 逐字","hasWordTiming":true,"lines":lines});
        let old = parking_lot::RwLock::new(HashMap::from([(1_i64, data.clone())]));
        let cache = JsonCache::new(128, Duration::from_secs(30 * 86400));
        let bytes = cache.get_or_load(1_i64, || data.clone());
        let before = || {
            let hit = old.read().get(&black_box(1)).unwrap().clone();
            serde_json::to_vec(&hit).unwrap()
        };
        let after = || cache.get_or_load(black_box(1), || unreachable!());
        assert_eq!(&before(), bytes.as_ref());
        assert!(Arc::ptr_eq(&bytes, &after()));
        fn median_ns<T>(n: usize, f: impl Fn() -> T) -> f64 {
            let mut samples = [0.0; 7];
            for sample in &mut samples {
                let start = Instant::now();
                for _ in 0..n {
                    black_box(f());
                }
                *sample = start.elapsed().as_nanos() as f64 / n as f64;
            }
            samples.sort_by(f64::total_cmp);
            samples[3]
        }
        let a = median_ns(100, before);
        let b = median_ns(500_000, after);
        println!(
            "{} bytes, old {a:.0} ns, new {b:.1} ns, {:.1}x",
            bytes.len(),
            a / b
        );
    }
}
