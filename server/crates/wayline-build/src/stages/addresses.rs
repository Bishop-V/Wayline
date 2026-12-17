//! The `addresses` stage: every address point in the extract, one JSON object a line.

use std::{
    fs::File,
    io::{BufWriter, Write as _},
    path::PathBuf,
};

use crate::{
    address::Address,
    osm::read_where,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const ADDRESSES_FILE: &str = "addresses.jsonl";

/// Reads every object with a house number and writes `addresses.jsonl`. Addresses on nodes are
/// written as they are read. Addressed buildings wait in memory, with the positions of their
/// corners, until the extract's ways have all been read, so memory grows with their number.
#[derive(Debug, Clone, Copy)]
pub struct Addresses;

impl Stage for Addresses {
    fn name(&self) -> &'static str {
        "addresses"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(ADDRESSES_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut written = 0_u64;
        write_atomically(&context.work_file(ADDRESSES_FILE), |path| {
            let mut out = BufWriter::new(File::create(path)?);
            let mut failed = None;
            // The reader gives nodes, then ways, then relations, each in id order, so the file
            // comes out the same on every run without sorting.
            read_where(&context.extract, Address::has_address, |feature| {
                if failed.is_some() {
                    return;
                }
                let Some(address) = Address::from_feature(&feature) else {
                    return;
                };
                let line = serde_json::to_writer(&mut out, &address)
                    .map_err(anyhow::Error::from)
                    .and_then(|()| out.write_all(b"\n").map_err(anyhow::Error::from));
                match line {
                    Ok(()) => written += 1,
                    Err(error) => failed = Some(error),
                }
            })?;
            if let Some(error) = failed {
                return Err(error);
            }
            out.flush()?;
            Ok(())
        })?;
        tracing::info!(addresses = written, "addresses read");
        Ok(())
    }
}
