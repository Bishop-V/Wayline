//! `new-module` and `new-endpoint`: the generators for the two most common server changes.
//!
//! Both write plain source from the templates in `xtask/templates/` and edit the few shared
//! files at marker comments, so the result builds and passes `cargo xtask check` straight away.
//! The markers are lines that hold `cargo xtask new-module` or `cargo xtask new-endpoint`;
//! keep them where they are.

use std::{
    fs,
    path::{Path, PathBuf},
};

/// The marker in the server's `build_modules`, `openapi` and in a module's `routes.rs`.
const MODULE_MARKER: &str = "// cargo xtask new-module adds";
const ROUTE_MARKER: &str = "// cargo xtask new-endpoint adds routes above this line.";
const PATH_MARKER: &str = "// cargo xtask new-endpoint adds paths above this line.";
const TEST_MARKER: &str = "// cargo xtask new-endpoint adds tests above this line.";

/// Names a module can't take: the crates that aren't modules.
const RESERVED: &[&str] = &["model", "kit", "core", "server", "build", "ffi"];

/// The HTTP methods an endpoint can use.
const METHODS: &[&str] = &["get", "post", "put", "patch", "delete"];

/// `cargo xtask new-module <name>`.
pub(crate) fn new_module(root: &Path, args: &[String]) -> Result<(), String> {
    let [name] = args else {
        return Err("usage: cargo xtask new-module <name>, for example `new-module places`".into());
    };
    check_module_name(name)?;
    let crate_name = format!("wayline-{name}");
    let dir = root.join("crates").join(&crate_name);
    if dir.exists() {
        return Err(format!("{} already exists", dir.display()));
    }
    let names = Names::of(name);

    // Check every shared file has its marker before writing anything, so a failure leaves
    // the tree as it was.
    let modules_rs = root.join("crates/wayline-server/src/modules.rs");
    let lib_rs = root.join("crates/wayline-server/src/lib.rs");
    let workspace_toml = root.join("Cargo.toml");
    let server_toml = root.join("crates/wayline-server/Cargo.toml");
    let boundaries_rs = root.join("xtask/src/boundaries.rs");
    let example = root.join("config/wayline.example.toml");
    let modules_text = read(&modules_rs)?;
    let lib_text = read(&lib_rs)?;
    let workspace_text = read(&workspace_toml)?;
    let server_text = read(&server_toml)?;
    let boundaries_text = read(&boundaries_rs)?;
    let example_text = read(&example)?;

    let modules_text = register_module(&modules_text, &names)?;
    let lib_text = insert_above(
        &lib_text,
        MODULE_MARKER,
        &format!("    doc.merge({}::openapi());\n", names.rust_crate),
    )?;
    let workspace_text = add_workspace_dependency(&workspace_text, &crate_name)?;
    let server_text = add_server_dependency(&server_text, &crate_name)?;
    let boundaries_text = add_layer(&boundaries_text, &crate_name)?;
    let example_text = add_example_section(&example_text, name);

    let files = [
        (
            "Cargo.toml",
            include_str!("../templates/module/Cargo.toml.in"),
        ),
        (
            "README.md",
            include_str!("../templates/module/README.md.in"),
        ),
        ("src/lib.rs", include_str!("../templates/module/lib.rs.in")),
        (
            "src/config.rs",
            include_str!("../templates/module/config.rs.in"),
        ),
        (
            "src/routes.rs",
            include_str!("../templates/module/routes.rs.in"),
        ),
        (
            "src/service.rs",
            include_str!("../templates/module/service.rs.in"),
        ),
    ];
    for (path, template) in files {
        write(&dir.join(path), &names.fill(template))?;
    }
    write(&modules_rs, &modules_text)?;
    write(&lib_rs, &lib_text)?;
    write(&workspace_toml, &workspace_text)?;
    write(&server_toml, &server_text)?;
    write(&boundaries_rs, &boundaries_text)?;
    write(&example, &example_text)?;
    format(root, &[&crate_name, "wayline-server"]);

    println!(
        "Created crates/{crate_name}, registered it in the server and switched it off in the example settings."
    );
    println!("Next:");
    println!(
        "  1. Say what it does in crates/{crate_name}/README.md and its Cargo.toml description."
    );
    println!("  2. Add an endpoint: cargo xtask new-endpoint {name} get /{name}/<path>");
    println!(
        "  3. Add it to the module table in docs/backend/design.md and the layer table there."
    );
    println!("  4. cargo xtask check");
    Ok(())
}

/// `cargo xtask new-endpoint <module> <method> <path>`.
pub(crate) fn new_endpoint(root: &Path, args: &[String]) -> Result<(), String> {
    let [module, method, path] = args else {
        return Err(
            "usage: cargo xtask new-endpoint <module> <method> <path>, for example `new-endpoint places get /places/{id}/hours`"
                .into(),
        );
    };
    let method = method.to_ascii_lowercase();
    if !METHODS.contains(&method.as_str()) {
        return Err(format!("the method must be one of {}", METHODS.join(", ")));
    }
    check_module_name(module)?;
    let endpoint = Endpoint::parse(&method, path)?;
    let names = Names::of(module);
    let routes_rs = root
        .join("crates")
        .join(format!("wayline-{module}"))
        .join("src/routes.rs");
    if !routes_rs.exists() {
        return Err(format!(
            "there's no module called {module}; make one with `cargo xtask new-module {module}`"
        ));
    }
    let text = read(&routes_rs)?;
    if text.contains(&format!("async fn {}(", endpoint.handler)) {
        return Err(format!(
            "{} already exists in {}",
            endpoint.handler,
            routes_rs.display()
        ));
    }
    let text = insert_above(&text, ROUTE_MARKER, &endpoint.route())?;
    let text = insert_above(
        &text,
        PATH_MARKER,
        &format!("        {},\n", endpoint.handler),
    )?;
    let text = insert_above(&text, TEST_MARKER, &endpoint.test())?;
    let text = insert_before_tests(&text, &endpoint.handler_source(&names))?;
    write(&routes_rs, &text)?;
    format(root, &[&format!("wayline-{module}")]);

    println!(
        "Added {} {} to crates/wayline-{module}/src/routes.rs as `{}`, answering 404 until it's written.",
        method.to_ascii_uppercase(),
        endpoint.path,
        endpoint.handler
    );
    println!("Next:");
    println!(
        "  1. Write the answer type in wayline-model, the logic in service.rs, and fill in the handler."
    );
    println!(
        "  2. Change the test `{}_answers` to the real answer.",
        endpoint.handler
    );
    println!("  3. List the endpoint in the module's README.md.");
    println!("  4. cargo xtask spec, then npm run api:types in the repository root.");
    println!("  5. cargo xtask check");
    Ok(())
}

fn check_module_name(name: &str) -> Result<(), String> {
    let well_formed = !name.is_empty()
        && name.len() <= 30
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && !name.ends_with('-')
        && !name.contains("--")
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !well_formed {
        return Err(format!(
            "`{name}` isn't a module name: use lower-case letters, digits and single hyphens, starting with a letter, like `places` or `air-quality`"
        ));
    }
    if RESERVED.contains(&name) {
        return Err(format!("`{name}` is taken by a crate that isn't a module"));
    }
    Ok(())
}

/// The spellings of a module's name that the templates need.
struct Names {
    /// The settings section and `Module::NAME`: `air-quality`.
    name: String,
    /// The Rust crate: `wayline_air_quality`.
    rust_crate: String,
    /// The module type: `AirQuality`.
    type_name: String,
}

impl Names {
    fn of(name: &str) -> Self {
        let type_name = name
            .split('-')
            .map(|part| {
                let mut chars = part.chars();
                chars.next().map_or_else(String::new, |first| {
                    first.to_ascii_uppercase().to_string() + chars.as_str()
                })
            })
            .collect();
        Self {
            name: name.to_owned(),
            rust_crate: format!("wayline_{}", name.replace('-', "_")),
            type_name,
        }
    }

    fn fill(&self, template: &str) -> String {
        template
            .replace("{{name}}", &self.name)
            .replace("{{rust_crate}}", &self.rust_crate)
            .replace("{{Type}}", &self.type_name)
    }
}

/// One endpoint to add.
struct Endpoint {
    method: String,
    /// Relative to the API base, starting with `/`: `/places/{id}/hours`.
    path: String,
    /// The handler's function name: `get_places_id_hours`.
    handler: String,
    /// Names of the path's `{parameters}`, in order.
    params: Vec<String>,
}

impl Endpoint {
    fn parse(method: &str, path: &str) -> Result<Self, String> {
        if !path.starts_with('/') || path.len() < 2 || path.ends_with('/') {
            return Err(format!(
                "the path must start with / and not end with one, relative to the API base, like /places/{{id}}/hours; got `{path}`"
            ));
        }
        let mut params = Vec::new();
        let mut words = vec![method.to_owned()];
        for segment in path.trim_start_matches('/').split('/') {
            let (word, is_param) = match segment.strip_prefix('{').and_then(|s| s.strip_suffix('}'))
            {
                Some(param) => (param, true),
                None => (segment, false),
            };
            let well_formed = !word.is_empty()
                && word
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
            if !well_formed {
                return Err(format!(
                    "`{segment}` in `{path}` isn't a path segment: use lower-case letters, digits, - and _, and {{name}} for a parameter"
                ));
            }
            if is_param && word.contains('-') {
                return Err(format!(
                    "the parameter {{{word}}} in `{path}` can't hold a hyphen; use _ instead"
                ));
            }
            let word = word.replace('-', "_");
            if is_param {
                if params.contains(&word) {
                    return Err(format!("`{path}` names the parameter {word} twice"));
                }
                params.push(word.clone());
            }
            words.push(word);
        }
        Ok(Self {
            method: method.to_owned(),
            path: path.to_owned(),
            handler: words.join("_"),
            params,
        })
    }

    fn route(&self) -> String {
        format!(
            "        .route(\"{}\", axum::routing::{}({}))\n",
            self.path, self.method, self.handler
        )
    }

    fn handler_source(&self, names: &Names) -> String {
        let params_doc = if self.params.is_empty() {
            String::new()
        } else {
            let list = self
                .params
                .iter()
                .map(|param| {
                    format!(
                        "(\"{param}\" = String, Path, description = \"Fill in: what {param} is\")"
                    )
                })
                .collect::<Vec<_>>()
                .join(", ");
            format!("    params({list}),\n")
        };
        let params_arg = match self.params.as_slice() {
            [] => String::new(),
            [one] => format!("    axum::extract::Path(_{one}): axum::extract::Path<String>,\n"),
            many => format!(
                "    axum::extract::Path(({})): axum::extract::Path<({})>,\n",
                many.iter()
                    .map(|param| format!("_{param}"))
                    .collect::<Vec<_>>()
                    .join(", "),
                many.iter().map(|_| "String").collect::<Vec<_>>().join(", ")
            ),
        };
        format!(
            "/// Not written yet: answers 404 until it is. Say here what it answers.
#[utoipa::path(
    {method},
    path = \"/api/wayline/v1{path}\",
    tag = \"{name}\",
{params_doc}    responses(
        (status = 200, description = \"Fill in: what this answers\", body = String),
        (status = 404, description = \"Not found\", body = wayline_model::Problem, content_type = \"application/problem+json\"),
    ),
)]
pub(crate) async fn {handler}(
    axum::extract::State(_module): axum::extract::State<Arc<{type_name}>>,
{params_arg}) -> Result<String, wayline_kit::ApiProblem> {{
    Err(wayline_model::ProblemKind::NotFound.into())
}}

",
            method = self.method,
            path = self.path,
            name = names.name,
            handler = self.handler,
            type_name = names.type_name,
        )
    }

    fn test(&self) -> String {
        let uri = self
            .path
            .split('/')
            .map(|segment| {
                if segment.starts_with('{') {
                    "example"
                } else {
                    segment
                }
            })
            .collect::<Vec<_>>()
            .join("/");
        format!(
            "    #[tokio::test]
    async fn {handler}_answers() {{
        let response = answer(\"{method}\", \"{uri}\").await;
        // Not written yet. Change this to the real answer once the handler is done.
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            response.headers()[\"content-type\"],
            \"application/problem+json\",
            \"the handler answered, not the router's fallback\"
        );
    }}

",
            handler = self.handler,
            method = self.method.to_ascii_uppercase(),
        )
    }
}

/// Adds the module to `build_modules`, making `modules` mutable on the first one.
fn register_module(text: &str, names: &Names) -> Result<String, String> {
    let text = text
        .replace(
            "    let modules = Modules {",
            "    let mut modules = Modules {",
        )
        .replace("    let _ = shared;\n", "");
    insert_above(
        &text,
        MODULE_MARKER,
        &format!(
            "    modules\n        .add::<{}::{}>(settings, shared)\n        .await?;\n",
            names.rust_crate, names.type_name
        ),
    )
}

fn add_workspace_dependency(text: &str, crate_name: &str) -> Result<String, String> {
    let anchor = "wayline-kit = { path = \"crates/wayline-kit\" }\n";
    if !text.contains(anchor) {
        return Err("can't find the wayline-kit line in the workspace Cargo.toml".into());
    }
    Ok(text.replacen(
        anchor,
        &format!("{anchor}{crate_name} = {{ path = \"crates/{crate_name}\" }}\n"),
        1,
    ))
}

fn add_server_dependency(text: &str, crate_name: &str) -> Result<String, String> {
    let anchor = "wayline-kit.workspace = true\n";
    if !text.contains(anchor) {
        return Err("can't find the wayline-kit line in wayline-server's Cargo.toml".into());
    }
    Ok(text.replacen(
        anchor,
        &format!("{anchor}{crate_name}.workspace = true\n"),
        1,
    ))
}

/// Gives a new module crate layer 2 in the boundary check, unless it already has a layer.
fn add_layer(text: &str, crate_name: &str) -> Result<String, String> {
    if text.contains(&format!("(\"{crate_name}\", ")) {
        return Ok(text.to_owned());
    }
    let anchor = "    (\"wayline-server\", 3),\n";
    if !text.contains(anchor) {
        return Err(
            "can't find wayline-server in the layer table in xtask/src/boundaries.rs".into(),
        );
    }
    Ok(text.replacen(anchor, &format!("    (\"{crate_name}\", 2),\n{anchor}"), 1))
}

fn add_example_section(text: &str, name: &str) -> String {
    let section = format!("[modules.{name}]");
    if text.contains(&section) {
        return text.to_owned();
    }
    let mut text = text.trim_end().to_owned();
    text.push_str(&format!(
        "\n\n# The {name} module. Its settings are listed in crates/wayline-{name}/README.md.\n# {section}\n# enabled = true\n"
    ));
    text
}

/// Inserts `addition` on the line above the one holding `marker`, which must appear once.
fn insert_above(text: &str, marker: &str, addition: &str) -> Result<String, String> {
    let mut found = text.match_indices(marker);
    let Some((at, _)) = found.next() else {
        return Err(format!("can't find the marker line `{marker}`"));
    };
    if found.next().is_some() {
        return Err(format!("the marker `{marker}` appears more than once"));
    }
    let line_start = text[..at].rfind('\n').map_or(0, |newline| newline + 1);
    Ok(format!(
        "{}{addition}{}",
        &text[..line_start],
        &text[line_start..]
    ))
}

/// Inserts a handler above the test module, or at the end when there is none.
fn insert_before_tests(text: &str, addition: &str) -> Result<String, String> {
    match text.find("#[cfg(test)]") {
        Some(at) => Ok(format!("{}{addition}{}", &text[..at], &text[at..])),
        None => Ok(format!("{}\n\n{}", text.trim_end(), addition.trim_end()) + "\n"),
    }
}

/// Runs rustfmt on the crates a generator wrote to, so their lines wrap the usual way.
fn format(root: &Path, packages: &[&str]) {
    let mut command = std::process::Command::new(super::cargo());
    command.arg("fmt").current_dir(root);
    for package in packages {
        command.args(["-p", package]);
    }
    match command.status() {
        Ok(status) if status.success() => {}
        _ => eprintln!("couldn't run cargo fmt; run it before committing"),
    }
}

fn read(path: &Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| format!("can't read {}: {error}", path.display()))
}

fn write(path: &PathBuf, text: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("can't create {}: {error}", parent.display()))?;
    }
    fs::write(path, text).map_err(|error| format!("can't write {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spells_module_names() {
        let names = Names::of("air-quality");
        assert_eq!(names.rust_crate, "wayline_air_quality");
        assert_eq!(names.type_name, "AirQuality");
        assert!(check_module_name("air-quality").is_ok());
        for bad in [
            "",
            "Places",
            "1places",
            "places-",
            "air--quality",
            "kit",
            "pl aces",
        ] {
            assert!(check_module_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn new_endpoint_refuses_a_bad_module_name_before_touching_files() {
        let root = Path::new("/nonexistent");
        for bad in ["../../x", "Foo_bar", "kit"] {
            let args = [bad.to_owned(), "get".to_owned(), "/x".to_owned()];
            let error = new_endpoint(root, &args).expect_err(bad);
            assert!(
                error.contains("module name") || error.contains("isn't a module"),
                "{error}"
            );
        }
    }

    #[test]
    fn names_handlers_after_the_method_and_path() {
        let endpoint = Endpoint::parse("get", "/places/{id}/hours").expect("a path");
        assert_eq!(endpoint.handler, "get_places_id_hours");
        assert_eq!(endpoint.params, ["id"]);
        let two = Endpoint::parse("delete", "/saved-lists/{list_id}/items/{item}").expect("a path");
        assert_eq!(two.handler, "delete_saved_lists_list_id_items_item");
        assert_eq!(two.params, ["list_id", "item"]);
        for bad in [
            "places",
            "/",
            "/places/",
            "/Places",
            "/places/{}",
            "/a/{x}/{x}",
            "/a b",
            "/a/{list-id}",
        ] {
            assert!(Endpoint::parse("get", bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn every_template_placeholder_is_filled() {
        let names = Names::of("air-quality");
        for template in [
            include_str!("../templates/module/Cargo.toml.in"),
            include_str!("../templates/module/README.md.in"),
            include_str!("../templates/module/lib.rs.in"),
            include_str!("../templates/module/config.rs.in"),
            include_str!("../templates/module/routes.rs.in"),
            include_str!("../templates/module/service.rs.in"),
        ] {
            let filled = names.fill(template);
            assert!(!filled.contains("{{"), "{filled}");
        }
        let routes = names.fill(include_str!("../templates/module/routes.rs.in"));
        for marker in [ROUTE_MARKER, PATH_MARKER, TEST_MARKER] {
            assert_eq!(routes.matches(marker).count(), 1, "{marker}");
        }
    }

    #[test]
    fn inserts_above_a_marker_once() {
        let text = "a\n    // marker here\nb\n";
        assert_eq!(
            insert_above(text, "// marker", "    new\n"),
            Ok("a\n    new\n    // marker here\nb\n".to_owned())
        );
        assert!(insert_above("a\n", "// marker", "x").is_err());
        assert!(insert_above("// marker\n// marker\n", "// marker", "x").is_err());
    }
}
