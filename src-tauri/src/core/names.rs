//! Per-platform file-name validation.
//!
//! The rules live behind a `Platform` value so every platform's rule set is
//! testable on any host. Production callers use `Platform::current()`.

use std::fmt;

/// The name rules of one operating system.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Windows,
    Linux,
}

impl Platform {
    /// The host platform.
    pub fn current() -> Self {
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(target_os = "windows")]
        {
            Self::Windows
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Self::Linux
        }
    }

    /// Windows and macOS default volumes are case-insensitive; Linux is not.
    pub fn is_case_insensitive(self) -> bool {
        !matches!(self, Self::Linux)
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            Self::MacOs => "macOS",
            Self::Windows => "Windows",
            Self::Linux => "Linux",
        };
        formatter.write_str(name)
    }
}

/// Result of validating one leaf name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NameCheck {
    /// A blocking problem, if the name cannot be used.
    pub error: Option<String>,
    /// A non-blocking note, for example Finder displaying `:` as `/`.
    pub warning: Option<String>,
}

impl NameCheck {
    fn valid() -> Self {
        Self {
            error: None,
            warning: None,
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self {
            error: Some(message.into()),
            warning: None,
        }
    }

    fn with_warning(mut self, message: impl Into<String>) -> Self {
        self.warning = Some(message.into());
        self
    }

    pub fn is_valid(&self) -> bool {
        self.error.is_none()
    }
}

/// Validate one leaf name (no directory separators) for `platform`.
pub fn validate_name(name: &str, platform: Platform) -> NameCheck {
    if name.is_empty() {
        return NameCheck::invalid("a name is required");
    }
    if name == "." || name == ".." {
        return NameCheck::invalid("`.` and `..` are not file names");
    }
    if name.contains('/') {
        return NameCheck::invalid("a name cannot contain `/`");
    }
    if name.contains('\0') {
        return NameCheck::invalid("a name cannot contain a NUL byte");
    }
    if name.len() > 255 {
        return NameCheck::invalid("a name cannot be longer than 255 bytes");
    }

    match platform {
        Platform::Linux => NameCheck::valid(),
        Platform::MacOs => {
            let check = NameCheck::valid();
            if name.contains(':') {
                return check.with_warning("macOS shows `:` as `/` in Finder");
            }
            check
        }
        Platform::Windows => {
            if let Some(character) = name
                .chars()
                .find(|character| is_windows_forbidden(*character))
            {
                return NameCheck::invalid(format!(
                    "Windows does not allow `{character}` in a name"
                ));
            }
            if name.ends_with('.') {
                return NameCheck::invalid("Windows does not allow a name ending in `.`");
            }
            if name.ends_with(' ') {
                return NameCheck::invalid("Windows does not allow a name ending in a space");
            }
            if is_windows_reserved(name) {
                return NameCheck::invalid(
                    "Windows reserves that name for a device; choose another",
                );
            }
            NameCheck::valid()
        }
    }
}

fn is_windows_forbidden(character: char) -> bool {
    matches!(character, '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*') || (character as u32) < 32
}

/// Windows reserves `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, and
/// `LPT1`–`LPT9` even when an extension follows.
fn is_windows_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    let upper = stem.to_ascii_uppercase();

    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }

    // Compare bytes: a non-ASCII stem can be four bytes long without its third
    // byte being a character boundary, so slicing `upper` here would panic.
    let bytes = upper.as_bytes();
    bytes.len() == 4
        && (bytes.starts_with(b"COM") || bytes.starts_with(b"LPT"))
        && (b'1'..=b'9').contains(&bytes[3])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_rules_apply_everywhere() {
        for platform in [Platform::MacOs, Platform::Windows, Platform::Linux] {
            for name in ["", ".", "..", "a/b", "a\0b"] {
                assert!(
                    !validate_name(name, platform).is_valid(),
                    "{platform} should reject {name:?}"
                );
            }
            assert!(!validate_name(&"a".repeat(256), platform).is_valid());
            assert!(validate_name(&"a".repeat(255), platform).is_valid());
        }
    }

    #[test]
    fn windows_rules_are_strict() {
        for name in [
            "CON",
            "con",
            "CON.txt",
            "PRN.log",
            "AUX",
            "NUL",
            "COM1",
            "com9.txt",
            "LPT1",
            "trailing.",
            "trailing ",
            "a<b",
            "a>b",
            "a:b",
            "a\"b",
            "a\\b",
            "a|b",
            "a?b",
            "a*b",
        ] {
            let check = validate_name(name, Platform::Windows);
            assert!(!check.is_valid(), "Windows should reject {name:?}");
            assert!(check.error.is_some());
        }
        assert!(validate_name("COM0", Platform::Windows).is_valid());
        assert!(validate_name("CONSOLE", Platform::Windows).is_valid());
    }

    #[test]
    fn windows_reserved_check_does_not_slice_inside_a_character() {
        // Four-byte names whose third byte is inside a multi-byte character.
        for name in ["abé", "aé1", "é", "COMé", "LPTé", "café ☕.txt"] {
            let check = validate_name(name, Platform::Windows);
            assert!(check.is_valid(), "Windows should allow {name:?}");
        }
    }

    #[test]
    fn macos_warns_about_colons_but_allows_them() {
        let check = validate_name("a:b", Platform::MacOs);
        assert!(check.is_valid());
        assert!(check.warning.is_some());
        assert!(validate_name("a:b", Platform::Linux).warning.is_none());
    }

    #[test]
    fn linux_allows_the_posix_set() {
        for name in ["a:b", "a?b", "a*b", "trailing.", "trailing ", "CON"] {
            assert!(
                validate_name(name, Platform::Linux).is_valid(),
                "Linux should allow {name:?}"
            );
        }
    }

    #[test]
    fn only_linux_is_case_sensitive() {
        assert!(Platform::MacOs.is_case_insensitive());
        assert!(Platform::Windows.is_case_insensitive());
        assert!(!Platform::Linux.is_case_insensitive());
    }
}
