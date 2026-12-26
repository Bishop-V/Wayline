//! Reading a `PMTiles` v3 archive: its header, its directories and one tile at a time.

#[cfg(not(unix))]
use std::io::{Seek as _, SeekFrom};
use std::{
    collections::HashMap,
    fs::File,
    io::Read as _,
    path::Path,
    sync::{Arc, Mutex, PoisonError},
};

use anyhow::Context as _;

/// The largest directory or tile read, so a broken file can't ask for all the memory.
const LARGEST: u64 = 32 << 20;
/// Leaf directories kept.
const KEPT_LEAVES: usize = 256;

#[derive(Debug)]
struct ArchiveFile(#[cfg(unix)] File, #[cfg(not(unix))] Mutex<File>);

impl ArchiveFile {
    fn new(file: File) -> Self {
        #[cfg(unix)]
        {
            Self(file)
        }
        #[cfg(not(unix))]
        {
            Self(Mutex::new(file))
        }
    }

    fn read_exact_at(&self, offset: u64, buf: &mut [u8]) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            std::os::unix::fs::FileExt::read_exact_at(&self.0, buf, offset)
        }
        #[cfg(not(unix))]
        {
            let mut file = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            file.seek(SeekFrom::Start(offset))?;
            file.read_exact(buf)
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    tile_id: u64,
    offset: u64,
    length: u64,
    run_length: u64,
}

#[derive(Debug)]
pub(crate) struct Archive {
    file: ArchiveFile,
    metadata: Option<Vec<u8>>,
    root: Vec<Entry>,
    leaves: Mutex<HashMap<u64, Arc<Vec<Entry>>>>,
    leaf_offset: u64,
    data_offset: u64,
    directory_compression: u8,
    tile_compression: u8,
    pub(crate) max_zoom: u8,
    /// West, south, east, north.
    pub(crate) bounds: [f64; 4],
}

impl Archive {
    /// Opens an archive of places: one whose layers are listed and don't include them is
    /// refused.
    pub(crate) fn open(path: &Path) -> anyhow::Result<Self> {
        let archive = Self::open_any(path)?;
        if let Some(metadata) = &archive.metadata {
            anyhow::ensure!(
                may_hold_places(metadata),
                "the archive has no layer of places"
            );
        }
        Ok(archive)
    }

    /// Opens an archive of vector tiles, whatever its layers.
    pub(crate) fn open_any(path: &Path) -> anyhow::Result<Self> {
        let mut file = File::open(path)?;
        let mut header = [0_u8; 127];
        file.read_exact(&mut header).context("reading the header")?;
        anyhow::ensure!(
            &header[0..7] == b"PMTiles" && header[7] == 3,
            "not a PMTiles v3 archive"
        );
        anyhow::ensure!(header[99] == 1, "the archive doesn't hold vector tiles");
        anyhow::ensure!(
            matches!(header[98], 1 | 2),
            "the archive's tiles use a compression that isn't read; only gzip is"
        );
        let number =
            |at: usize| u64::from_le_bytes(header[at..at + 8].try_into().expect("eight bytes"));
        let degrees = |at: usize| {
            let bytes = header[at..at + 4].try_into().expect("four bytes");
            f64::from(i32::from_le_bytes(bytes)) / 1e7
        };
        let file = ArchiveFile::new(file);
        let directory_compression = header[97];
        let root = directory(&decompress(
            read(&file, number(8), number(16))?,
            directory_compression,
        )?)?;
        let metadata = if number(32) > 0 {
            let packed = read(&file, number(24), number(32))?;
            Some(decompress(packed, directory_compression)?)
        } else {
            None
        };
        Ok(Self {
            metadata,
            file,
            root,
            leaves: Mutex::default(),
            leaf_offset: number(40),
            data_offset: number(56),
            directory_compression,
            tile_compression: header[98],
            max_zoom: header[101],
            bounds: [degrees(102), degrees(106), degrees(110), degrees(114)],
        })
    }

    /// The tile with this id, decompressed.
    pub(crate) fn tile(&self, id: u64) -> anyhow::Result<Option<Vec<u8>>> {
        let mut entry = find(&self.root, id);
        // A leaf never points to another in archives anything writes, but the format allows it.
        for _ in 0..3 {
            let Some(found) = entry else {
                return Ok(None);
            };
            if found.run_length > 0 {
                if id - found.tile_id >= found.run_length {
                    return Ok(None);
                }
                let bytes = read(&self.file, self.data_offset + found.offset, found.length)?;
                return decompress(bytes, self.tile_compression).map(Some);
            }
            entry = find(&self.leaf(found)?, id);
        }
        anyhow::bail!("the archive's directories nest too deep")
    }

    /// Calls `visit` with every tile whose id is in `ids`, in order of id, decompressed.
    pub(crate) fn each(
        &self,
        ids: std::ops::Range<u64>,
        visit: &mut dyn FnMut(u64, &[u8]) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        self.walk(&self.root, &ids, 0, visit)
    }

    fn walk(
        &self,
        entries: &[Entry],
        ids: &std::ops::Range<u64>,
        depth: u8,
        visit: &mut dyn FnMut(u64, &[u8]) -> anyhow::Result<()>,
    ) -> anyhow::Result<()> {
        anyhow::ensure!(depth < 4, "the archive's directories nest too deep");
        for (index, entry) in entries.iter().enumerate() {
            if entry.tile_id >= ids.end {
                break;
            }
            if entry.run_length == 0 {
                // A leaf holds ids up to where the next entry starts.
                if entries
                    .get(index + 1)
                    .is_none_or(|next| next.tile_id > ids.start)
                {
                    self.walk(&self.leaf(*entry)?, ids, depth + 1, visit)?;
                }
                continue;
            }
            let from = entry.tile_id.max(ids.start);
            let to = entry.tile_id.saturating_add(entry.run_length).min(ids.end);
            if from >= to {
                continue;
            }
            let bytes = read(&self.file, self.data_offset + entry.offset, entry.length)?;
            let plain = decompress(bytes, self.tile_compression)?;
            for id in from..to {
                visit(id, &plain)?;
            }
        }
        Ok(())
    }

    fn leaf(&self, entry: Entry) -> anyhow::Result<Arc<Vec<Entry>>> {
        let leaves = || self.leaves.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(leaf) = leaves().get(&entry.offset) {
            return Ok(Arc::clone(leaf));
        }
        let bytes = read(&self.file, self.leaf_offset + entry.offset, entry.length)?;
        let leaf = Arc::new(directory(&decompress(bytes, self.directory_compression)?)?);
        let mut kept = leaves();
        if kept.len() >= KEPT_LEAVES {
            kept.clear();
        }
        kept.insert(entry.offset, Arc::clone(&leaf));
        Ok(leaf)
    }
}

/// False only when the metadata lists the archive's layers and places aren't among them, as for
/// a map of roads alone, which then can't count as somewhere with places to search.
fn may_hold_places(metadata: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(metadata)
        .ok()
        .and_then(|metadata| {
            let layers = metadata.get("vector_layers")?.as_array()?;
            Some(layers.iter().any(|layer| layer["id"] == "pois"))
        })
        .unwrap_or(true)
}

/// The last entry that starts at or before the id.
fn find(entries: &[Entry], id: u64) -> Option<Entry> {
    let after = entries.partition_point(|entry| entry.tile_id <= id);
    after.checked_sub(1).map(|index| entries[index])
}

fn read(file: &ArchiveFile, offset: u64, length: u64) -> anyhow::Result<Vec<u8>> {
    anyhow::ensure!(length <= LARGEST, "a part of the archive is too large");
    let mut bytes = vec![0; usize::try_from(length)?];
    file.read_exact_at(offset, &mut bytes)?;
    Ok(bytes)
}

fn decompress(bytes: Vec<u8>, compression: u8) -> anyhow::Result<Vec<u8>> {
    match compression {
        1 => Ok(bytes),
        2 => {
            let mut plain = Vec::new();
            flate2::read::GzDecoder::new(bytes.as_slice())
                .take(LARGEST)
                .read_to_end(&mut plain)?;
            Ok(plain)
        }
        other => anyhow::bail!("the archive uses compression {other}; only gzip is read"),
    }
}

fn directory(bytes: &[u8]) -> anyhow::Result<Vec<Entry>> {
    let mut at = crate::tile::Reader::new(bytes);
    let count = usize::try_from(at.varint()?)?;
    anyhow::ensure!(count <= bytes.len(), "a directory is cut short");
    let mut entries = vec![
        Entry {
            tile_id: 0,
            offset: 0,
            length: 0,
            run_length: 0,
        };
        count
    ];
    let mut id = 0_u64;
    for entry in &mut entries {
        id = id.saturating_add(at.varint()?);
        entry.tile_id = id;
    }
    for entry in &mut entries {
        entry.run_length = at.varint()?;
    }
    for entry in &mut entries {
        entry.length = at.varint()?;
    }
    let mut next = 0_u64;
    for entry in &mut entries {
        let value = at.varint()?;
        entry.offset = if value == 0 { next } else { value - 1 };
        next = entry.offset.saturating_add(entry.length);
    }
    Ok(entries)
}

/// A tile's id in a `PMTiles` archive: tiles of lower zooms first, then along a Hilbert curve.
pub fn tile_id(z: u8, x: u32, y: u32) -> u64 {
    let mut id: u64 = ((1_u64 << z) * (1_u64 << z) - 1) / 3;
    let (mut tx, mut ty) = (u64::from(x), u64::from(y));
    let mut step = if z == 0 { 0 } else { 1_u64 << (z - 1) };
    while step > 0 {
        let rx = tx & step;
        let ry = ty & step;
        id += ((3 * rx) ^ ry) * step;
        if ry == 0 {
            if rx != 0 {
                tx = step - 1 - (tx & (step - 1));
                ty = step - 1 - (ty & (step - 1));
            }
            std::mem::swap(&mut tx, &mut ty);
        }
        step >>= 1;
    }
    id
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "test assertions")]
mod tests {
    use std::io::Write as _;

    use super::*;

    #[test]
    fn concurrent_positional_reads_return_exact_slices() {
        let path = std::env::temp_dir().join(format!("wayline-archive-{}.bin", std::process::id()));
        let payload: Vec<u8> = (0_u8..=255).cycle().take(4096).collect();
        std::fs::File::create(&path)
            .unwrap()
            .write_all(&payload)
            .unwrap();
        let file = ArchiveFile::new(File::open(&path).unwrap());
        let file = &file;
        let payload = payload.as_slice();
        std::thread::scope(|scope| {
            let handles: Vec<_> = (0..4_u64)
                .map(|worker| {
                    scope.spawn(move || {
                        for chunk in 0..16_u64 {
                            let offset = ((worker * 16 + chunk) % 32) * 128;
                            let bytes = read(file, offset, 128).unwrap();
                            assert_eq!(bytes, &payload[offset as usize..(offset + 128) as usize]);
                        }
                    })
                })
                .collect();
            for handle in handles {
                handle.join().unwrap();
            }
        });
        let _ = std::fs::remove_file(&path);
    }
}
