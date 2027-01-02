//! Shared cc-switch unified Pi model catalog lookup (`~/.pi/agent/models.json`)
//! for Claude Code and Gemini CLI.

use std::collections::BTreeMap;

use crate::commands::acp::env::parse_simple_dotenv;

/// Model ids from the cc-switch unified Pi catalog that backs Claude Code's
/// active provider credentials (`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`).
pub(crate) fn cc_switch_claude_model_catalog(
    runtime_env: &BTreeMap<String, String>,
) -> Vec<(String, String, Option<String>)> {
    let base_url = runtime_env
        .get("ANTHROPIC_BASE_URL")
        .map(|value| normalize_catalog_url(value));
    let api_key = runtime_env.get("ANTHROPIC_AUTH_TOKEN").map(String::as_str);
    cc_switch_model_catalog_for(
        runtime_env,
        base_url,
        api_key,
        provider_serves_claude_protocol,
        claude_picker_catalog_id,
    )
}

/// Model ids from the cc-switch unified Pi catalog that backs Gemini CLI's
/// active provider credentials (`GOOGLE_GEMINI_BASE_URL` / `GEMINI_API_KEY`).
///
/// Falls back to `<GEMINI_CLI_HOME>/.env` when `runtime_env` does not override
/// the keys directly.
pub(crate) fn cc_switch_gemini_model_catalog(
    runtime_env: &BTreeMap<String, String>,
) -> Vec<(String, String, Option<String>)> {
    let dotenv = load_gemini_dotenv_raw(runtime_env)
        .map(|raw| parse_simple_dotenv(&raw))
        .unwrap_or_default();
    let resolve = |key: &str| -> Option<String> {
        runtime_env
            .get(key)
            .or_else(|| dotenv.get(key))
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let base_url = resolve("GOOGLE_GEMINI_BASE_URL").map(|value| normalize_catalog_url(&value));
    let api_key = resolve("GEMINI_API_KEY");
    cc_switch_model_catalog_for(
        runtime_env,
        base_url,
        api_key.as_deref(),
        provider_serves_gemini_gateway,
        gemini_picker_catalog_id,
    )
}

pub(crate) fn load_gemini_dotenv_raw(runtime_env: &BTreeMap<String, String>) -> Option<String> {
    let env = crate::parsers::AgentEnv::from_overrides(runtime_env.clone());
    let path = crate::parsers::gemini::resolve_gemini_base_dir_for_env(&env).join(".env");
    std::fs::read_to_string(path).ok()
}

fn cc_switch_model_catalog_for(
    runtime_env: &BTreeMap<String, String>,
    base_url: Option<String>,
    api_key: Option<&str>,
    serves_gateway: fn(&serde_json::Value) -> bool,
    keep_model_id: fn(&str, bool) -> bool,
) -> Vec<(String, String, Option<String>)> {
    let Some(base_url) = base_url.filter(|value| !value.is_empty()) else {
        return Vec::new();
    };
    let path = crate::commands::acp::pi_agent_dir_for_env(runtime_env).join("models.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    let Some(providers) = root.get("providers").and_then(serde_json::Value::as_object) else {
        return Vec::new();
    };

    let has_exact_key_match = api_key.is_some_and(|expected_key| {
        providers.values().any(|provider| {
            provider
                .get("baseUrl")
                .and_then(serde_json::Value::as_str)
                .map(normalize_catalog_url)
                .is_some_and(|provider_url| provider_url == base_url)
                && provider
                    .get("apiKey")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|provider_key| provider_key == expected_key)
        })
    });

    let mut rows = Vec::new();
    for provider in providers.values() {
        let Some(provider_url) = provider
            .get("baseUrl")
            .and_then(serde_json::Value::as_str)
            .map(normalize_catalog_url)
        else {
            continue;
        };
        if provider_url != base_url {
            continue;
        }
        if has_exact_key_match {
            let Some(actual) = api_key else {
                continue;
            };
            if provider.get("apiKey").and_then(serde_json::Value::as_str) != Some(actual) {
                continue;
            }
        }
        let Some(models) = provider.get("models").and_then(serde_json::Value::as_array) else {
            continue;
        };
        let gateway = serves_gateway(provider);
        for model in models {
            let Some(id) = model.get("id").and_then(serde_json::Value::as_str) else {
                continue;
            };
            if !keep_model_id(id, gateway) {
                continue;
            }
            let name = model
                .get("name")
                .and_then(serde_json::Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(id)
                .to_string();
            rows.push((
                id.to_string(),
                name,
                Some("cc-switch provider catalog".to_string()),
            ));
        }
    }
    rows.sort_by(|a, b| a.0.cmp(&b.0));
    rows.dedup_by(|a, b| a.0 == b.0);
    rows
}

fn provider_serves_claude_protocol(provider: &serde_json::Value) -> bool {
    match provider
        .get("api")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
    {
        None | Some("") => true,
        Some("anthropic-messages" | "anthropic") => true,
        Some(_) => false,
    }
}

fn claude_picker_catalog_id(id: &str, anthropic_gateway: bool) -> bool {
    is_claude_catalog_id(id) || anthropic_gateway
}

fn provider_serves_gemini_gateway(provider: &serde_json::Value) -> bool {
    match provider
        .get("api")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
    {
        None | Some("") => true,
        Some(
            "google-generative-ai"
            | "google"
            | "gemini"
            | "anthropic-messages"
            | "anthropic",
        ) => true,
        Some(_) => false,
    }
}

fn gemini_picker_catalog_id(id: &str, gemini_gateway: bool) -> bool {
    is_gemini_catalog_id(id) || gemini_gateway
}

fn is_gemini_catalog_id(id: &str) -> bool {
    let leaf = id.rsplit(['/', ':']).next().unwrap_or(id);
    leaf.starts_with("gemini-")
}

fn is_claude_catalog_id(id: &str) -> bool {
    id.starts_with("claude-") || id.contains(".anthropic.claude-")
}

fn normalize_catalog_url(value: &str) -> String {
    let trimmed = value.trim().trim_end_matches('/');
    trimmed
        .strip_suffix("/v1beta")
        .or_else(|| trimmed.strip_suffix("/v1"))
        .unwrap_or(trimmed)
        .trim_end_matches('/')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_catalog_url_strips_trailing_slash_and_v1() {
        assert_eq!(
            normalize_catalog_url(" https://gw.example/v1/ "),
            "https://gw.example"
        );
        assert_eq!(
            normalize_catalog_url("https://gw.example/v1beta/"),
            "https://gw.example"
        );
        assert_eq!(
            normalize_catalog_url("https://gw.example/"),
            "https://gw.example"
        );
    }
}
