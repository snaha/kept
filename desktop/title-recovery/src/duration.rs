// One indexed medium at a time. Both sides use deciseconds. A scanned
// duration may be rounded to seconds, or include encoder padding.
use serde::Serialize;

const MIN_ORDERED: usize = 5;
const MIN_UNORDERED: usize = 6;
const MAX_TRACKS: usize = 100;
const TOLERANCE: u16 = 15;
const MIN_DISTINCT: usize = 5;
const PARTIAL_MIN: usize = 9;
const MAX_RESULTS: usize = 64;

#[derive(Serialize, Debug)]
pub struct Hit {
    index: usize,
    positions: Vec<Option<usize>>,
}

fn near(a: u16, b: u16) -> bool {
    a.abs_diff(b) <= TOLERANCE
}

// Input = local lengths followed by fixed-width catalog rows, little endian.
// Never accept a partial page or truncate an ambiguous result set.
pub fn search(bytes: &[u8], count: usize, width: usize, ordered: bool) -> Option<Vec<Hit>> {
    if !(MIN_ORDERED..=MAX_TRACKS).contains(&count)
        || !(MIN_ORDERED..=MAX_TRACKS).contains(&width)
        || count.abs_diff(width) > 1
        || bytes.len() < count * 2
        || (bytes.len() - count * 2) % (width * 2) != 0
    {
        return None;
    }
    let mut hits = Vec::new();
    if (!ordered && count < MIN_UNORDERED) || (count != width && count < PARTIAL_MIN) {
        return Some(hits);
    }
    let word = |p: &[u8]| u16::from_le_bytes([p[0], p[1]]);
    let (query, catalog) = bytes.split_at(count * 2);
    let local: Vec<_> = query.chunks_exact(2).map(word).collect();
    let mut sorted = local.clone();
    sorted.sort_unstable();
    sorted.dedup_by(|a, b| near(*a, *b));
    if sorted.len() < MIN_DISTINCT || sorted[0] == 0 {
        return Some(hits);
    }

    let mut lengths = [0; MAX_TRACKS];
    let mut order = [0usize; MAX_TRACKS];
    let lengths = &mut lengths[..width];
    let order = &mut order[..width];
    let mut local_order: Vec<_> = (0..count).collect();
    local_order.sort_unstable_by_key(|&i| local[i]);
    for (index, block) in catalog.chunks_exact(width * 2).enumerate() {
        let read = |j: usize| word(&block[j * 2..]);
        let positions = if ordered && count == width {
            if !(0..count).all(|j| near(local[j], read(j))) {
                continue;
            }
            (0..count).map(Some).collect()
        } else {
            // Ordered folders with a gap and unnumbered folders require
            // one-to-one duration agreement. Never assign a near-tie.
            // Extremes are usually more selective than the median. If a
            // local track may be absent, only one extreme must be present.
            let has = |i: usize| {
                block
                    .chunks_exact(2)
                    .any(|p| near(word(p), local[local_order[i]]))
            };
            let possible = if count > width {
                has(0) || has(count - 1)
            } else {
                has(0) && has(count - 1)
            };
            if !possible {
                continue;
            }
            for j in 0..width {
                lengths[j] = read(j);
                order[j] = j;
            }
            order.sort_unstable_by_key(|&j| lengths[j]);
            let (mut i, mut j) = (0, 0);
            let mut matched = 0;
            while i < count && j < width {
                let (a, b) = (local[local_order[i]], lengths[order[j]]);
                if near(a, b) {
                    matched += 1;
                    i += 1;
                    j += 1;
                } else if a < b {
                    i += 1;
                } else {
                    j += 1;
                }
                if matched + (count - i).min(width - j) < count.min(width) {
                    break;
                }
            }
            if matched != count.min(width) {
                continue;
            }
            local
                .iter()
                .map(|&a| {
                    let mut options = lengths.iter().enumerate().filter(|&(_, &b)| near(a, b));
                    let (pos, &b) = options.next()?;
                    (options.next().is_none() && local.iter().filter(|&&v| near(v, b)).count() == 1)
                        .then_some(pos)
                })
                .collect()
        };
        hits.push(Hit { index, positions });
        if hits.len() > MAX_RESULTS {
            return None;
        }
    }
    Some(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn scan(local: &[u16], reference: &[u16], ordered: bool) -> Vec<Hit> {
        let bytes = local
            .iter()
            .chain(reference)
            .flat_map(|x| x.to_le_bytes())
            .collect::<Vec<_>>();
        search(&bytes, local.len(), reference.len(), ordered).unwrap()
    }
    #[test]
    fn sequence_and_rounding() {
        let album = [1000, 2000, 3000, 4000, 5000];
        let mut other = [1008, 2000, 3002, 3999, 5001];
        assert_eq!(scan(&album, &other, true)[0].positions[2], Some(2));
        other.swap(0, 1);
        assert!(scan(&album, &other, true).is_empty());
        assert!(scan(&album, &album, false).is_empty());
        assert!(scan(&[1000; 6], &[1000; 6], true).is_empty());
        assert!(search(&[1; 27], 6, 6, true).is_none());
    }
    #[test]
    fn shuffled_tracks_with_ambiguous_neighbors() {
        let album = [1000, 2000, 3000, 4000, 5000, 5005];
        let mut other = album;
        other.reverse();
        assert_eq!(
            scan(&album, &other, false)[0].positions,
            [Some(5), Some(4), Some(3), Some(2), None, None]
        );
        other[0] = 6100;
        assert!(scan(&album, &other, false).is_empty());
    }
    #[test]
    fn a_single_missing_track_does_not_shift_the_rest() {
        let album = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000];
        let other = [1000, 2000, 3000, 4000, 4500, 5000, 6000, 7000, 8000, 9000];
        assert_eq!(scan(&album, &other, true)[0].positions[4], Some(5));
        assert_eq!(scan(&other, &album, false)[0].positions[4], None);
    }
}
