//! Pixel shape of old stills whose headers can't be taken at their word.
//!
//! - **PCX** has two DPI fields, and paint programs stored the screen resolution in
//!   them (320x200, 640x480). ffmpeg divides one by the other.
//! - **ILBM/PBM** has a pixel aspect, but Deluxe Paint on the PC stored that of the
//!   screen mode it was started in: 5:6, whatever the size of the picture. An Amiga
//!   file has a `CAMG` chunk (its screen mode) and an aspect that goes with it.

/// Width and height, of a picture or of one pixel.
type Pair = (u32, u32);

/// Full-screen sizes that were shown on a 4:3 monitor with non-square pixels, and
/// their pixel aspect (width:height). 640x256 is the Amiga's, at its usual 1:2.
const SCREENS: &[(Pair, Pair)] = &[
    ((320, 200), (5, 6)),
    ((320, 400), (5, 3)),
    ((320, 480), (2, 1)),
    ((360, 240), (8, 9)),
    ((360, 480), (16, 9)),
    ((640, 200), (5, 12)),
    ((640, 256), (1, 2)),
    ((640, 350), (35, 48)),
    ((640, 400), (5, 6)),
];

/// The pixel aspect to use instead of the one ffmpeg reads, or `None` to keep
/// ffmpeg's: another format, a trustworthy header, or one too short to read.
pub fn pixel_aspect(src: &[u8]) -> Option<Pair> {
    if src.starts_with(b"FORM") {
        ilbm(src)
    } else if src.first() == Some(&0x0a) {
        pcx(src)
    } else {
        None
    }
}

fn from_size(w: u32, h: u32) -> Option<Pair> {
    if w * 3 == h * 4 {
        return Some((1, 1));
    }
    let screen = SCREENS.iter().find(|(size, _)| *size == (w, h))?;
    Some(screen.1)
}

fn pcx(src: &[u8]) -> Option<Pair> {
    // Past the magic byte: version, encoding (always 1), bits per pixel; then the
    // window as inclusive xmin, ymin, xmax, ymax.
    let head = src.get(..12)?;
    if head[2] != 1 {
        return None;
    }
    let le = |at: usize| u32::from(u16::from_le_bytes([head[at], head[at + 1]]));
    let w = (le(8) + 1).checked_sub(le(4))?;
    let h = (le(10) + 1).checked_sub(le(6))?;
    from_size(w, h).or(Some((1, 1)))
}

fn ilbm(src: &[u8]) -> Option<Pair> {
    if !matches!(src.get(8..12)?, b"ILBM" | b"PBM ") {
        return None;
    }
    let mut bmhd = None;
    let mut amiga = false;
    let mut at = 12;
    while let Some(head) = src.get(at..at + 8) {
        let len = u32::from_be_bytes(head[4..8].try_into().ok()?) as usize;
        match &head[..4] {
            b"BMHD" => bmhd = src.get(at + 8..at + 28),
            b"CAMG" => amiga = true,
            b"BODY" => break,
            _ => {}
        }
        // Chunks are padded to an even length.
        at = at.checked_add(8)?.checked_add(len)?.checked_add(len & 1)?;
    }
    let bmhd = bmhd?;
    let be = |at: usize| u32::from(u16::from_be_bytes([bmhd[at], bmhd[at + 1]]));
    let (w, h) = (be(0), be(2));
    let (page_w, page_h) = (be(16), be(18));
    if w * 3 == h * 4 {
        return Some((1, 1));
    }
    if amiga {
        return None;
    }
    // A strip cut from a screen keeps that screen's pixels; a picture bigger than
    // the page wasn't drawn for it.
    from_size(w, h).or(if w <= page_w && h <= page_h {
        None
    } else {
        Some((1, 1))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pcx_of(w: u16, h: u16, dpi: (u16, u16)) -> Vec<u8> {
        let mut b = vec![0x0a, 5, 1, 8, 0, 0, 0, 0];
        for v in [w - 1, h - 1, dpi.0, dpi.1] {
            b.extend(v.to_le_bytes());
        }
        b
    }

    fn iff_of(
        kind: &[u8; 4],
        size: (u16, u16),
        aspect: (u8, u8),
        page: (u16, u16),
        camg: Option<u32>,
    ) -> Vec<u8> {
        let mut b = b"FORM\0\0\0\0".to_vec();
        b.extend(kind);
        // An odd-length chunk first, to cover the padding.
        b.extend(b"ANNO\0\0\0\x03abc\0BMHD\0\0\0\x14");
        b.extend(size.0.to_be_bytes());
        b.extend(size.1.to_be_bytes());
        b.extend([0, 0, 0, 0, 8, 0, 1, 0, 0, 0, aspect.0, aspect.1]);
        b.extend(page.0.to_be_bytes());
        b.extend(page.1.to_be_bytes());
        if let Some(mode) = camg {
            b.extend(b"CAMG\0\0\0\x04");
            b.extend(mode.to_be_bytes());
        }
        b.extend(b"BODY\0\0\0\0");
        b
    }

    #[test]
    fn pcx_dpi_is_ignored() {
        // Gathering 97, "Sweet And Sour".
        assert_eq!(pixel_aspect(&pcx_of(320, 200, (640, 400))), Some((5, 6)));
        assert_eq!(pixel_aspect(&pcx_of(640, 480, (640, 480))), Some((1, 1)));
        // A demo's texture.
        assert_eq!(pixel_aspect(&pcx_of(256, 256, (320, 200))), Some((1, 1)));
    }

    #[test]
    fn deluxe_paint_aspect_is_checked_against_the_size() {
        let pbm = |size| pixel_aspect(&iff_of(b"PBM ", size, (5, 6), (320, 200), None));
        assert_eq!(pbm((320, 200)), Some((5, 6)));
        // Assembly 95, "Nut Fish".
        assert_eq!(pbm((320, 400)), Some((5, 3)));
        assert_eq!(pbm((360, 240)), Some((8, 9)));
        assert_eq!(pbm((640, 480)), Some((1, 1)));
        assert_eq!(pbm((256, 256)), Some((1, 1)));
        assert_eq!(pbm((320, 55)), None);
    }

    #[test]
    fn an_amiga_screen_mode_is_trusted() {
        let amiga =
            |size, aspect| pixel_aspect(&iff_of(b"ILBM", size, aspect, size, Some(0x21000)));
        assert_eq!(amiga((320, 200), (44, 44)), None);
        assert_eq!(amiga((640, 256), (22, 44)), None);
        // …except where the size is 4:3 as it stands.
        assert_eq!(amiga((640, 480), (22, 26)), Some((1, 1)));
    }

    #[test]
    fn other_and_broken_files_are_left_to_ffmpeg() {
        assert_eq!(pixel_aspect(b""), None);
        assert_eq!(pixel_aspect(b"GIF89a"), None);
        assert_eq!(pixel_aspect(b"FORM\0\0\0\0ILBMBMHD\xff\xff\xff\xff"), None);
        assert_eq!(pixel_aspect(b"FORM\0\0\0\08SVXVHDR\0\0\0\0"), None);
        assert_eq!(pixel_aspect(&[0x0a, 5, 1]), None);
    }
}
