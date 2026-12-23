use zed_extension_api::{
    self as zed,
    serde_json::Value,
    settings::LspSettings,
    Command, LanguageServerId, Result, Worktree,
};

struct MonocleUnityExtension;

impl MonocleUnityExtension {
    fn resolve_unity_project_and_lsp_script(worktree: &Worktree) -> Option<(String, String)> {
        let root = worktree
            .root_path()
            .trim_end_matches(&['/', '\\'][..])
            .to_string();

        // 1. Direct Unity project root (contains synced Library/Monocle/mcp/monocle-lsp.js)
        if worktree
            .read_text_file("Library/Monocle/mcp/monocle-lsp.js")
            .is_ok()
        {
            let script = format!("{root}/Library/Monocle/mcp/monocle-lsp.js");
            return Some((root, script));
        }

        // 2. Linked worktree hub (e.g. Monocle's external `UPM Packages` Zed worktree)
        if let Ok(marker_raw) = worktree.read_text_file(".zed/monocle-project.json") {
            if let Ok(Value::Object(map)) = zed::serde_json::from_str::<Value>(&marker_raw) {
                if let Some(Value::String(project_root)) = map.get("projectRoot") {
                    let clean_root = project_root
                        .trim()
                        .trim_end_matches(&['/', '\\'][..])
                        .to_string();
                    if !clean_root.is_empty() {
                        let script = format!("{clean_root}/Library/Monocle/mcp/monocle-lsp.js");
                        return Some((clean_root, script));
                    }
                }
            }
        }

        None
    }
}

impl zed::Extension for MonocleUnityExtension {
    fn new() -> Self {
        Self
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Command> {
        let lsp_settings = LspSettings::for_worktree(language_server_id.as_ref(), worktree).ok();

        if let Some(binary) = lsp_settings.as_ref().and_then(|s| s.binary.as_ref()) {
            if let (Some(path), Some(args)) = (binary.path.as_ref(), binary.arguments.as_ref()) {
                if !path.trim().is_empty() && !args.is_empty() {
                    let env = binary
                        .env
                        .as_ref()
                        .map(|m| m.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                        .unwrap_or_else(|| worktree.shell_env());
                    return Ok(Command {
                        command: path.clone(),
                        args: args.clone(),
                        env,
                    });
                }
            }
        }

        let (project_root, script_path) = Self::resolve_unity_project_and_lsp_script(worktree)
            .ok_or_else(|| {
                "Not a synced Monocle Unity workspace (run 'Assets > Monocle > Sync Workspace Now' in Unity).".to_string()
            })?;

        let custom_node = lsp_settings
            .as_ref()
            .and_then(|s| s.binary.as_ref())
            .and_then(|b| b.path.clone())
            .filter(|p| !p.trim().is_empty());

        let node_binary = match custom_node {
            Some(path) => path,
            None => match zed::node_binary_path() {
                Ok(managed_node) => managed_node,
                Err(_) => worktree.which("node").ok_or_else(|| {
                    "Could not locate Node.js runtime for monocle-unity-lsp.".to_string()
                })?,
            },
        };

        Ok(Command {
            command: node_binary,
            args: vec![
                script_path,
                "--project-path".to_string(),
                project_root,
            ],
            env: worktree.shell_env(),
        })
    }

    fn language_server_initialization_options(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &Worktree,
    ) -> Result<Option<Value>> {
        Ok(
            LspSettings::for_worktree(language_server_id.as_ref(), worktree)
                .ok()
                .and_then(|s| s.initialization_options),
        )
    }
}

zed::register_extension!(MonocleUnityExtension);
