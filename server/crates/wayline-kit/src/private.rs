use std::fmt;

/// A value that must never reach a log, a trace or a metric label.
///
/// Wrap search text, coordinates, place and account IDs, addresses and tokens in `Private` as
/// soon as they arrive. `Debug` and `Display` print `[private]`, so a stray `?value` in a log
/// line shows nothing. Read the value with [`Private::expose`], which is easy to search for in
/// review.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub struct Private<T>(T);

impl<T> Private<T> {
    /// Wraps a value.
    pub const fn new(value: T) -> Self {
        Self(value)
    }

    /// Reads the value. Use it only where the value does its job, never to log it.
    pub const fn expose(&self) -> &T {
        &self.0
    }

    /// Unwraps the value.
    pub fn into_inner(self) -> T {
        self.0
    }
}

impl<T> From<T> for Private<T> {
    fn from(value: T) -> Self {
        Self(value)
    }
}

impl<T> fmt::Debug for Private<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[private]")
    }
}

impl<T> fmt::Display for Private<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[private]")
    }
}

#[cfg(test)]
mod tests {
    use super::Private;

    #[test]
    fn hides_the_value_when_formatted() {
        let query = Private::new(String::from("coffee near 12.34,56.78"));
        assert_eq!(format!("{query:?}"), "[private]");
        assert_eq!(format!("{query}"), "[private]");
        assert_eq!(format!("{:?}", Some(&query)), "Some([private])");
    }

    #[test]
    fn gives_the_value_back_when_asked() {
        let id = Private::from(42_u64);
        assert_eq!(*id.expose(), 42);
        assert_eq!(id.into_inner(), 42);
    }
}
