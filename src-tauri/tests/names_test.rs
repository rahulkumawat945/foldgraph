//! Name validation across all three rule sets.

use foldgraph::core::names::{validate_name, Platform};

const PLATFORMS: [Platform; 3] = [Platform::MacOs, Platform::Windows, Platform::Linux];

#[test]
fn shared_rules_reject_empty_dots_separators_and_nul() {
    for platform in PLATFORMS {
        for name in ["", ".", "..", "a/b", "a\0b"] {
            let check = validate_name(name, platform);
            assert!(
                !check.is_valid(),
                "{platform} should reject {name:?}: {check:?}"
            );
            assert!(check.error.is_some());
        }
    }
}

#[test]
fn names_are_capped_at_255_bytes() {
    let longest = "a".repeat(255);
    let too_long = "a".repeat(256);

    for platform in PLATFORMS {
        assert!(
            validate_name(&longest, platform).is_valid(),
            "{platform} should allow 255 bytes"
        );
        assert!(
            !validate_name(&too_long, platform).is_valid(),
            "{platform} should reject 256 bytes"
        );
    }

    // Multi-byte characters count bytes, not characters.
    let unicode = "é".repeat(128); // 256 bytes in UTF-8
    assert!(!validate_name(&unicode, Platform::Linux).is_valid());
}

#[test]
fn windows_rejects_forbidden_characters_and_trailing_marks() {
    for name in [
        "a<b",
        "a>b",
        "a:b",
        "a\"b",
        "a\\b",
        "a|b",
        "a?b",
        "a*b",
        "trailing.",
        "trailing ",
        "a\tb",
    ] {
        assert!(
            !validate_name(name, Platform::Windows).is_valid(),
            "Windows should reject {name:?}"
        );
    }

    for name in ["plain", "with space", "café ☕.txt", ".hidden"] {
        assert!(
            validate_name(name, Platform::Windows).is_valid(),
            "Windows should allow {name:?}"
        );
    }
}

#[test]
fn windows_reserved_device_names_are_rejected_with_or_without_extension() {
    for name in [
        "CON",
        "con",
        "Con.txt",
        "PRN",
        "PRN.log",
        "AUX",
        "NUL",
        "COM1",
        "com9.txt",
        "LPT1",
        "LPT9.tar.gz",
    ] {
        assert!(
            !validate_name(name, Platform::Windows).is_valid(),
            "Windows should reserve {name:?}"
        );
    }

    for name in ["COM0", "COM10", "LPT0", "CONSOLE", "NULL", "com", "lpt"] {
        assert!(
            validate_name(name, Platform::Windows).is_valid(),
            "Windows should allow {name:?}"
        );
    }
}

#[test]
fn windows_reserved_check_handles_non_ascii_names() {
    // Four-byte strings whose third byte is inside a multi-byte character used
    // to panic while checking the COM/LPT prefixes.
    for name in ["abé", "aé1", "é", "COMé", "LPTé", "ñame", "日本"] {
        let check = validate_name(name, Platform::Windows);
        assert!(check.is_valid(), "Windows should allow {name:?}: {check:?}");
    }
    // The reserved forms next to them must still be rejected.
    for name in ["COM1", "LPT9.txt"] {
        assert!(
            !validate_name(name, Platform::Windows).is_valid(),
            "Windows should still reserve {name:?}"
        );
    }
}

#[test]
fn macos_warns_about_colons_without_blocking() {
    let check = validate_name("a:b", Platform::MacOs);
    assert!(check.is_valid());
    assert!(
        check.warning.as_deref().unwrap_or("").contains("Finder"),
        "expected a Finder warning, got {check:?}"
    );

    let linux = validate_name("a:b", Platform::Linux);
    assert!(linux.is_valid());
    assert!(linux.warning.is_none());
}

#[test]
fn linux_allows_anything_except_the_posix_separators() {
    for name in [
        "a:b",
        "a?b",
        "a*b",
        "a\"b",
        "trailing.",
        "trailing ",
        "CON",
        "a<b",
        "a|b",
    ] {
        assert!(
            validate_name(name, Platform::Linux).is_valid(),
            "Linux should allow {name:?}"
        );
    }
}
