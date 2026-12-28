//! The same street shapes as the server's tiles, worked out by a browser that can't get those:
//! offline in a saved area, or on a site whose server has none.
//!
//! JavaScript makes an instance for each tile (`src/device-streets.worker.ts`): `begin`, then for
//! each map file around the tile `room`, which says where to put its bytes, and `basemap` or
//! `markings`, then `finish` and `tile`, which say how long the tile is and where.

use std::cell::RefCell;

use wayline_streets::{
    Ways,
    markings::Markings,
    shapes,
    tile::{Frame, read, write},
};

#[derive(Default)]
struct Work {
    frame: Option<Frame>,
    ways: Ways,
    /// What JavaScript handed over last.
    given: Vec<u8>,
    tile: Vec<u8>,
}

thread_local! {
    static WORK: RefCell<Work> = RefCell::default();
}

/// Starts the tile at column `x` and row `y`.
#[unsafe(no_mangle)]
pub extern "C" fn begin(x: u32, y: u32) {
    WORK.replace(Work {
        frame: Some(Frame::new(x, y)),
        ..Work::default()
    });
}

/// Makes room for a file of `bytes`, and says where it goes.
#[unsafe(no_mangle)]
pub extern "C" fn room(bytes: usize) -> *mut u8 {
    WORK.with_borrow_mut(|work| {
        work.given = vec![0; bytes];
        work.given.as_mut_ptr()
    })
}

/// Adds the streets of the basemap tile in the room, and says whether it could be read.
#[unsafe(no_mangle)]
pub extern "C" fn basemap(x: u32, y: u32) -> bool {
    WORK.with_borrow_mut(|work| {
        let Work {
            frame: Some(frame),
            ways,
            given,
            ..
        } = work
        else {
            return false;
        };
        read(ways, *frame, given, x, y).is_ok()
    })
}

/// Adds the street markings in the room, and says whether they could be read.
#[unsafe(no_mangle)]
pub extern "C" fn markings() -> bool {
    WORK.with_borrow_mut(|work| {
        let (Some(frame), Ok(markings)) = (work.frame, Markings::parse(&work.given)) else {
            return false;
        };
        markings.add(&mut work.ways, frame);
        true
    })
}

/// Works the tile out, and says how many bytes it has.
#[unsafe(no_mangle)]
pub extern "C" fn finish() -> usize {
    WORK.with_borrow_mut(|work| {
        if let Some(frame) = work.frame {
            work.tile = write(&shapes(&work.ways), frame);
        }
        work.tile.len()
    })
}

/// Where the finished tile is.
#[unsafe(no_mangle)]
pub extern "C" fn tile() -> *const u8 {
    WORK.with_borrow(|work| work.tile.as_ptr())
}
