//! Account pictures: whatever comes in, an upload or a copy of the OpenStreetMap profile's
//! picture, is decoded, turned upright, cropped square, made no larger than [`SIDE`] pixels and
//! written out again as PNG. Writing a new file keeps nothing of the original's metadata (camera,
//! place, time), and the server never serves a file as it was sent.

use std::io::Cursor;

use image::{
    DynamicImage, ImageDecoder as _, ImageFormat, ImageReader, Limits, imageops::FilterType,
};

/// The largest picture accepted, in bytes.
pub(crate) const MAX_PICTURE_BYTES: usize = 5 * 1024 * 1024;
/// The width and height of a stored picture, at most. Smaller pictures keep their size.
pub(crate) const SIDE: u32 = 256;
/// The widest or tallest picture that is decoded at all.
const MAX_DIMENSION: u32 = 8_000;
/// The most memory one decode may take.
const MAX_ALLOCATION: u64 = 256 * 1024 * 1024;

/// Why a picture was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PictureError {
    /// Larger than [`MAX_PICTURE_BYTES`].
    TooLarge,
    /// Not a PNG, JPEG, WebP or GIF picture, or one that can't be read.
    Unreadable,
}

/// Turns a picture as sent into the PNG that is stored. Slow: run it off the async threads.
pub(crate) fn prepare(bytes: &[u8]) -> Result<Vec<u8>, PictureError> {
    if bytes.len() > MAX_PICTURE_BYTES {
        return Err(PictureError::TooLarge);
    }
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| PictureError::Unreadable)?;
    if !matches!(
        reader.format(),
        Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif)
    ) {
        return Err(PictureError::Unreadable);
    }
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| PictureError::Unreadable)?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_ALLOCATION);
    decoder
        .set_limits(limits)
        .map_err(|_| PictureError::Unreadable)?;
    let orientation = decoder
        .orientation()
        .map_err(|_| PictureError::Unreadable)?;
    let mut picture = DynamicImage::from_decoder(decoder).map_err(|_| PictureError::Unreadable)?;
    picture.apply_orientation(orientation);

    let side = picture.width().min(picture.height());
    if side == 0 {
        return Err(PictureError::Unreadable);
    }
    let square = picture.crop_imm(
        (picture.width() - side) / 2,
        (picture.height() - side) / 2,
        side,
        side,
    );
    let square = if side > SIDE {
        square.resize_exact(SIDE, SIDE, FilterType::Lanczos3)
    } else {
        square
    };
    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(square.to_rgba8())
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|_| PictureError::Unreadable)?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use image::{ImageBuffer, Rgba, RgbaImage};

    use super::*;

    fn encoded(picture: &RgbaImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        let picture = DynamicImage::ImageRgba8(picture.clone());
        let picture = if format == ImageFormat::Jpeg {
            DynamicImage::ImageRgb8(picture.to_rgb8())
        } else {
            picture
        };
        picture.write_to(&mut out, format).expect("encodes");
        out.into_inner()
    }

    fn decode(png: &[u8]) -> DynamicImage {
        image::load_from_memory_with_format(png, ImageFormat::Png).expect("a PNG")
    }

    #[test]
    fn large_pictures_are_cropped_square_and_made_smaller() {
        let wide: RgbaImage = ImageBuffer::from_fn(1200, 800, |x, _| {
            if !(200..1000).contains(&x) {
                Rgba([255, 0, 0, 255])
            } else {
                Rgba([0, 0, 255, 255])
            }
        });
        for format in [ImageFormat::Png, ImageFormat::Jpeg] {
            let stored = decode(&prepare(&encoded(&wide, format)).expect("accepted"));
            assert_eq!((stored.width(), stored.height()), (SIDE, SIDE));
            // The crop keeps the middle, which is all blue.
            let corner = stored.to_rgba8().get_pixel(2, 2).0;
            assert!(corner[2] > 200 && corner[0] < 60, "{corner:?}");
        }
    }

    #[test]
    fn small_pictures_keep_their_size() {
        let small: RgbaImage = ImageBuffer::from_pixel(100, 120, Rgba([10, 200, 10, 255]));
        let stored = decode(&prepare(&encoded(&small, ImageFormat::Png)).expect("accepted"));
        assert_eq!((stored.width(), stored.height()), (100, 100));
    }

    #[test]
    fn metadata_is_not_kept() {
        let small: RgbaImage = ImageBuffer::from_pixel(40, 40, Rgba([1, 2, 3, 255]));
        let mut png = encoded(&small, ImageFormat::Png);
        // A text chunk with a location, put in before the end of the file.
        let chunk = b"tEXtComment\0lat=51.0447 lon=-114.0719";
        let mut text = Vec::new();
        text.extend_from_slice(&u32::try_from(chunk.len() - 4).unwrap_or(0).to_be_bytes());
        text.extend_from_slice(chunk);
        text.extend_from_slice(&[0, 0, 0, 0]);
        let end = png.len() - 12;
        png.splice(end..end, text);
        let stored = prepare(&png).expect("accepted");
        assert!(!stored.windows(4).any(|window| window == b"tEXt"));
        assert!(!stored.windows(3).any(|window| window == b"lat"));
    }

    #[test]
    fn other_files_and_large_ones_are_refused() {
        assert_eq!(prepare(b"not a picture"), Err(PictureError::Unreadable));
        assert_eq!(
            prepare(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
            Err(PictureError::Unreadable)
        );
        assert_eq!(
            prepare(&vec![0; MAX_PICTURE_BYTES + 1]),
            Err(PictureError::TooLarge)
        );
    }
}
