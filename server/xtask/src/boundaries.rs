//! The crate boundary check: a crate may depend only on crates in lower layers.
//!
//! The layers are the table in docs/backend/design.md, "Crates and their boundaries". A new
//! crate must be added to `LAYERS` before the check passes, which is the point: every crate's
//! place is decided once, in review.

use std::{collections::BTreeMap, path::Path, process::Command};

use serde::Deserialize;

/// Each workspace crate and its layer. Lower numbers are lower layers.
const LAYERS: &[(&str, u8)] = &[
    ("wayline-model", 0),
    ("wayline-core", 1),
    ("wayline-kit", 1),
    ("wayline-basemap", 1),
    ("wayline-streets", 2),
    ("wayline-search", 2),
    ("wayline-places", 2),
    ("wayline-routing", 2),
    ("wayline-transit", 2),
    ("wayline-live", 2),
    ("wayline-packs", 2),
    ("wayline-accounts", 2),
    ("wayline-context", 2),
    ("wayline-build", 3),
    ("wayline-server", 4),
    ("wayline-ffi", 3),
    ("wayline-streets-wasm", 3),
];

/// Crates outside the layers: tools that never ship in the server.
const TOOLS: &[&str] = &["xtask"];

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    dependencies: Vec<Dependency>,
}

#[derive(Deserialize)]
struct Dependency {
    name: String,
    kind: Option<String>,
}

pub(crate) fn check(root: &Path) -> Result<(), String> {
    let output = Command::new(super::cargo())
        .args([
            "metadata",
            "--format-version",
            "1",
            "--no-deps",
            "--offline",
        ])
        .current_dir(root)
        .output()
        .map_err(|error| format!("couldn't run cargo metadata: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    let metadata: Metadata = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("couldn't read cargo metadata: {error}"))?;
    let edges = metadata
        .packages
        .iter()
        .map(|package| {
            let deps = package
                .dependencies
                .iter()
                // Test-only dependencies don't ship, so they may cross layers.
                .filter(|dep| dep.kind.as_deref() != Some("dev"))
                .map(|dep| dep.name.clone())
                .collect();
            (package.name.clone(), deps)
        })
        .collect();
    let problems = find_problems(&edges);
    if problems.is_empty() {
        println!("Crate boundaries hold.");
        Ok(())
    } else {
        Err(format!(
            "crate boundaries broken (see docs/backend/design.md, \"Crates and their boundaries\"):\n  {}",
            problems.join("\n  ")
        ))
    }
}

/// Every broken rule in the workspace's dependency edges, as a line each.
fn find_problems(edges: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    let layers: BTreeMap<&str, u8> = LAYERS.iter().copied().collect();
    let mut problems = Vec::new();
    for (crate_name, deps) in edges {
        if TOOLS.contains(&crate_name.as_str()) {
            continue;
        }
        let Some(&layer) = layers.get(crate_name.as_str()) else {
            problems.push(format!(
                "{crate_name} has no layer: add it to LAYERS in xtask/src/boundaries.rs and the table in design.md"
            ));
            continue;
        };
        for dep in deps {
            if TOOLS.contains(&dep.as_str()) {
                problems.push(format!("{crate_name} depends on the tool {dep}"));
            } else if let Some(&dep_layer) = layers.get(dep.as_str()) {
                if dep_layer >= layer {
                    problems.push(format!(
                        "{crate_name} (layer {layer}) depends on {dep} (layer {dep_layer}); \
                         a crate may depend only on lower layers. Between modules, use a trait in wayline-kit"
                    ));
                }
            } else if dep.starts_with("wayline-") {
                problems.push(format!("{crate_name} depends on {dep}, which has no layer"));
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::find_problems;

    fn edges(list: &[(&str, &[&str])]) -> BTreeMap<String, Vec<String>> {
        list.iter()
            .map(|(name, deps)| {
                (
                    (*name).to_owned(),
                    deps.iter().map(|dep| (*dep).to_owned()).collect(),
                )
            })
            .collect()
    }

    #[test]
    fn allows_lower_layers() {
        let graph = edges(&[
            ("wayline-model", &["serde"]),
            ("wayline-kit", &["wayline-model"]),
            ("wayline-search", &["wayline-kit", "wayline-model"]),
            ("wayline-server", &["wayline-search", "wayline-kit"]),
            ("xtask", &["serde_json"]),
        ]);
        assert!(find_problems(&graph).is_empty());
    }

    #[test]
    fn refuses_a_module_depending_on_another_module() {
        let graph = edges(&[("wayline-places", &["wayline-search"])]);
        assert_eq!(find_problems(&graph).len(), 1);
    }

    #[test]
    fn refuses_model_depending_on_kit() {
        let graph = edges(&[("wayline-model", &["wayline-kit"])]);
        assert_eq!(find_problems(&graph).len(), 1);
    }

    #[test]
    fn refuses_a_crate_with_no_layer() {
        let graph = edges(&[("wayline-new", &[])]);
        assert_eq!(find_problems(&graph).len(), 1);
    }
}
