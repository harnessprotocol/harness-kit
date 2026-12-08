//! Surface ids and renamed-id aliases, from the registry.
//!
//! `generated/surfaces.json` comes from the TypeScript surface registry
//! (apps/desktop/scripts/generate-write-scope.mjs, run through
//! `pnpm --filter harness-kit-desktop generate:registry`), and a vitest test
//! fails CI when it is stale. Adding or renaming a surface in the registry
//! needs no edit here.

use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

const SURFACES_JSON: &str = include_str!("../generated/surfaces.json");

#[derive(Debug, Deserialize)]
struct Surfaces {
    ids: Vec<String>,
    /// Legacy id -> the surface it was renamed to. Rows already in the state
    /// database keep their old ids; readers resolve them here.
    renamed: HashMap<String, String>,
}

fn surfaces() -> &'static Surfaces {
    static SURFACES: OnceLock<Surfaces> = OnceLock::new();
    SURFACES.get_or_init(|| {
        serde_json::from_str(SURFACES_JSON).expect("generated surfaces.json must parse")
    })
}

/// Every registry surface id (current spellings only).
pub(crate) fn ids() -> &'static [String] {
    &surfaces().ids
}

/// The canonical id for `id`; any name that is not a legacy alias passes through.
pub(crate) fn resolve(id: &str) -> &str {
    surfaces().renamed.get(id).map_or(id, String::as_str)
}

/// True when `id` is a registry id or a legacy alias of one.
pub(crate) fn is_known(id: &str) -> bool {
    let canonical = resolve(id);
    surfaces().ids.iter().any(|known| known == canonical)
}

/// Every spelling a stored row may carry for `id`: canonical first, then the
/// legacy aliases that resolve to it (sorted, so the order is stable).
pub(crate) fn spellings(id: &str) -> Vec<&str> {
    let canonical = resolve(id);
    let mut aliases: Vec<&str> = surfaces()
        .renamed
        .iter()
        .filter(|(_, to)| to.as_str() == canonical)
        .map(|(alias, _)| alias.as_str())
        .collect();
    aliases.sort_unstable();
    let mut all = vec![canonical];
    all.extend(aliases);
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_generated_id_is_known_and_canonical() {
        assert!(!ids().is_empty());
        for id in ids() {
            assert!(is_known(id), "{id}");
            assert_eq!(resolve(id), id);
        }
    }

    #[test]
    fn a_renamed_id_resolves_to_a_registry_id_and_is_not_one_itself() {
        assert!(!surfaces().renamed.is_empty());
        for (old, current) in &surfaces().renamed {
            assert!(ids().contains(current), "{old} -> {current}");
            assert!(!ids().contains(old), "{old}");
            assert!(is_known(old));
            assert_eq!(resolve(old), current);
            assert_eq!(spellings(old)[0], current);
            assert!(spellings(current).contains(&old.as_str()));
        }
    }

    #[test]
    fn an_unknown_id_is_not_known_and_passes_through() {
        assert!(!is_known("not-a-surface"));
        assert_eq!(resolve("not-a-surface"), "not-a-surface");
        assert_eq!(spellings("not-a-surface"), ["not-a-surface"]);
    }
}
