//! Writes small OpenStreetMap PBF files for tests, so the tests need no downloads or tools.
//!
//! Only what the reader needs: uncompressed blobs, plain (not dense) nodes, ways and
//! relations, each in its own group.

#![allow(dead_code, unreachable_pub)]

pub mod cities;

use std::path::Path;

/// One object to write.
pub enum Object {
    Node {
        id: i64,
        lon: f64,
        lat: f64,
        tags: Vec<(String, String)>,
    },
    Way {
        id: i64,
        refs: Vec<i64>,
        tags: Vec<(String, String)>,
    },
    Relation {
        id: i64,
        members: Vec<(i64, &'static str)>,
        tags: Vec<(String, String)>,
    },
}

/// A node.
pub fn node(id: i64, lon: f64, lat: f64, tags: &[(&str, &str)]) -> Object {
    Object::Node {
        id,
        lon,
        lat,
        tags: owned(tags),
    }
}

/// A way through the given nodes.
pub fn way(id: i64, refs: &[i64], tags: &[(&str, &str)]) -> Object {
    Object::Way {
        id,
        refs: refs.to_vec(),
        tags: owned(tags),
    }
}

/// A relation whose members are ways, each with a role.
pub fn relation(id: i64, members: &[(i64, &'static str)], tags: &[(&str, &str)]) -> Object {
    Object::Relation {
        id,
        members: members.to_vec(),
        tags: owned(tags),
    }
}

fn owned(tags: &[(&str, &str)]) -> Vec<(String, String)> {
    tags.iter()
        .map(|&(key, value)| (key.to_owned(), value.to_owned()))
        .collect()
}

/// 16 December 2025, in seconds: every object's timestamp.
pub const TIMESTAMP_SECONDS: i64 = 1_765_843_200;

/// Writes the objects to a PBF file, nodes first, then ways, then relations.
pub fn write(path: &Path, objects: &[Object]) {
    let mut file = Vec::new();
    let mut header = Vec::new();
    bytes(&mut header, 4, b"OsmSchema-V0.6");
    blob(&mut file, "OSMHeader", &header);

    let mut strings: Vec<String> = vec![String::new()];
    let mut index = |text: &str| -> u64 {
        match strings.iter().position(|seen| seen == text) {
            Some(position) => position as u64,
            None => {
                strings.push(text.to_owned());
                (strings.len() - 1) as u64
            }
        }
    };

    let mut nodes = Vec::new();
    let mut ways = Vec::new();
    let mut relations = Vec::new();
    for object in objects {
        match object {
            Object::Node { id, lon, lat, tags } => {
                let mut message = Vec::new();
                key(&mut message, 1, 0);
                varint(&mut message, zigzag(*id));
                tag_fields(&mut message, tags, &mut index);
                info(&mut message);
                key(&mut message, 8, 0);
                varint(&mut message, zigzag((lat * 1e7).round() as i64));
                key(&mut message, 9, 0);
                varint(&mut message, zigzag((lon * 1e7).round() as i64));
                bytes(&mut nodes, 1, &message);
            }
            Object::Way { id, refs, tags } => {
                let mut message = Vec::new();
                key(&mut message, 1, 0);
                varint(&mut message, *id as u64);
                tag_fields(&mut message, tags, &mut index);
                info(&mut message);
                packed(&mut message, 8, &deltas(refs));
                bytes(&mut ways, 3, &message);
            }
            Object::Relation { id, members, tags } => {
                let mut message = Vec::new();
                key(&mut message, 1, 0);
                varint(&mut message, *id as u64);
                tag_fields(&mut message, tags, &mut index);
                info(&mut message);
                let roles: Vec<u64> = members.iter().map(|(_, role)| index(role)).collect();
                packed(&mut message, 8, &roles);
                let ids: Vec<i64> = members.iter().map(|(id, _)| *id).collect();
                packed(&mut message, 9, &deltas(&ids));
                packed(&mut message, 10, &vec![1; members.len()]);
                bytes(&mut relations, 4, &message);
            }
        }
    }

    let mut block = Vec::new();
    let mut table = Vec::new();
    for text in &strings {
        bytes(&mut table, 1, text.as_bytes());
    }
    bytes(&mut block, 1, &table);
    for group in [nodes, ways, relations] {
        if !group.is_empty() {
            bytes(&mut block, 2, &group);
        }
    }
    blob(&mut file, "OSMData", &block);
    std::fs::write(path, file).expect("writing the test extract");
}

fn tag_fields(
    message: &mut Vec<u8>,
    tags: &[(String, String)],
    index: &mut impl FnMut(&str) -> u64,
) {
    let keys: Vec<u64> = tags.iter().map(|(key, _)| index(key)).collect();
    let values: Vec<u64> = tags.iter().map(|(_, value)| index(value)).collect();
    packed(message, 2, &keys);
    packed(message, 3, &values);
}

fn info(message: &mut Vec<u8>) {
    let mut info = Vec::new();
    key(&mut info, 1, 0);
    varint(&mut info, 1);
    key(&mut info, 2, 0);
    // In units of the default date granularity, a thousand milliseconds.
    varint(&mut info, TIMESTAMP_SECONDS as u64);
    bytes(message, 4, &info);
}

fn deltas(values: &[i64]) -> Vec<u64> {
    let mut last = 0;
    values
        .iter()
        .map(|value| {
            let delta = value - last;
            last = *value;
            zigzag(delta)
        })
        .collect()
}

fn blob(file: &mut Vec<u8>, kind: &str, data: &[u8]) {
    let mut blob = Vec::new();
    bytes(&mut blob, 1, data);
    key(&mut blob, 2, 0);
    varint(&mut blob, data.len() as u64);
    let mut header = Vec::new();
    bytes(&mut header, 1, kind.as_bytes());
    key(&mut header, 3, 0);
    varint(&mut header, blob.len() as u64);
    file.extend_from_slice(&(header.len() as u32).to_be_bytes());
    file.extend_from_slice(&header);
    file.extend_from_slice(&blob);
}

fn packed(message: &mut Vec<u8>, field: u64, values: &[u64]) {
    if values.is_empty() {
        return;
    }
    let mut data = Vec::new();
    for value in values {
        varint(&mut data, *value);
    }
    bytes(message, field, &data);
}

fn bytes(message: &mut Vec<u8>, field: u64, data: &[u8]) {
    key(message, field, 2);
    varint(message, data.len() as u64);
    message.extend_from_slice(data);
}

fn key(message: &mut Vec<u8>, field: u64, wire_type: u64) {
    varint(message, field << 3 | wire_type);
}

fn varint(message: &mut Vec<u8>, mut value: u64) {
    loop {
        let byte = (value & 0x7f) as u8;
        value >>= 7;
        if value == 0 {
            message.push(byte);
            return;
        }
        message.push(byte | 0x80);
    }
}

fn zigzag(value: i64) -> u64 {
    ((value << 1) ^ (value >> 63)) as u64
}
