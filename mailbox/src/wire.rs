//! The browser SDK frames each payload as an 8-byte big-endian header length,
//! a JSON header, then the body.
use anyhow::{ensure, Result};

const TEXT: &str = r#"{"mimeType":"text/plain","headers":""}"#;

pub fn unframe(bytes: &[u8]) -> Result<&[u8]> {
    if bytes.first() == Some(&b'{') {
        return Ok(bytes);
    }
    ensure!(bytes.len() >= 8, "short frame");
    let n = u64::from_be_bytes(bytes[..8].try_into()?) as usize;
    ensure!(n <= bytes.len() - 8, "bad header length");
    Ok(&bytes[8 + n..])
}

pub fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = (TEXT.len() as u64).to_be_bytes().to_vec();
    out.extend_from_slice(TEXT.as_bytes());
    out.extend_from_slice(body);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        assert_eq!(unframe(&frame(b"{\"a\":1}")).unwrap(), b"{\"a\":1}");
    }

    #[test]
    fn rejects_bad_lengths() {
        assert!(unframe(&[0; 4]).is_err());
        assert!(unframe(&[255; 16]).is_err());
    }
}
