//! The `addresses` stage: every address point in the extract, one JSON object a line, then the
//! house numbers that are missing between them.

use std::{
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
};

use crate::{
    address::Address,
    house_numbers::HouseNumbers,
    osm::read_where,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const ADDRESSES_FILE: &str = "addresses.jsonl";

/// Reads every object with a house number and writes `addresses.jsonl`. Addresses on nodes are
/// written as they are read. Addressed buildings wait in memory, with the positions of their
/// corners, until the extract's ways have all been read, so memory grows with their number. So does the
/// short record of each numbered house that the missing numbers are worked out from.
#[derive(Debug, Clone, Copy)]
pub struct Addresses;

impl Stage for Addresses {
    fn name(&self) -> &'static str {
        "addresses"
    }

    fn version(&self) -> u32 {
        // 2: with the numbers missing between houses.
        // 3: a street with two names is split into them.
        3
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(ADDRESSES_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut written = 0_u64;
        let mut estimated = 0_u64;
        write_atomically(&context.work_file(ADDRESSES_FILE), |path| {
            let mut out = BufWriter::new(File::create(path)?);
            let mut failed = None;
            let mut house_numbers = HouseNumbers::default();
            // The reader gives nodes, then ways, then relations, each in id order, so the file
            // comes out the same on every run without sorting.
            read_where(&context.extract, Address::has_address, |feature| {
                if failed.is_some() {
                    return;
                }
                let Some(address) = Address::from_feature(&feature) else {
                    return;
                };
                house_numbers.add(&address);
                match write_line(&mut out, &address) {
                    Ok(()) => written += 1,
                    Err(error) => failed = Some(error),
                }
            })?;
            if let Some(error) = failed {
                return Err(error);
            }
            for address in house_numbers.missing(&context.extract)? {
                write_line(&mut out, &address)?;
                estimated += 1;
            }
            out.flush()?;
            Ok(())
        })?;
        tracing::info!(addresses = written, estimated, "addresses read");
        Ok(())
    }
}

fn write_line(out: &mut impl Write, address: &Address) -> anyhow::Result<()> {
    serde_json::to_writer(&mut *out, address)?;
    out.write_all(b"\n")?;
    Ok(())
}
