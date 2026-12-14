# Accessibility and keyboard

How Google Maps works with screen readers and the keyboard, and what it tells people about step-free access. Checked 2026-12-12.

## Screen readers

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: Google supports ChromeVox with Chrome on Chromebooks, NVDA or JAWS with Firefox on Windows, and VoiceOver with Safari on Mac. | [Accessibility help (computer)][hc-a11y] | **Partly.** Buttons and panels carry labels and roles throughout ([index.html](../../index.html), [main.ts](../../src/main.ts)). Not formally tested with each screen reader. Not yet tested with each screen reader. |
| Android supports TalkBack. Lens in Maps works with a screen reader and describes nearby places with category chips (not on tablets). | [Accessibility help (Android)][hc-a11y-android] | **Not checked.** The Android app's screen-reader support hasn't been compared. There is no Lens. |
| To make the map bigger on a computer, Google points people to browser zoom (Ctrl or ⌘ with +, − or 0). | [Accessibility help (computer)][hc-a11y] | **Matches.** Works; panels reflow as the window narrows. |
| One-handed zoom on Android: double-tap, then drag. | [Accessibility help (Android)][hc-a11y-android] | **Matches.** MapLibre supports the same gesture. |

## Keyboard map mode

| Google Maps | Source | Wayline today |
|---|---|---|
| Press Tab until the map has focus. A highlighted square appears on the map, and below it a numbered list of the places inside the square. | [Accessibility help (computer)][hc-a11y] | **Partly.** With the map focused, arrow keys pan smoothly and + and - zoom ([keyboard-pan.ts](../../src/keyboard-pan.ts)); keyboard activation of a pin moves focus into its details. No numbered list of places in view. |

## Keyboard shortcuts (web)

Google's only published list ([Accessibility help (computer)][hc-a11y]):

| Key | Google Maps | Wayline today |
|---|---|---|
| Arrow keys | Pan the map | **Matches.** Holding a key pans continuously, and reduced motion makes it step instead. |
| Shift + arrow keys | Move the highlighted square one step | **Doesn't match.** No highlighted square. |
| + / − | Zoom in and out | **Matches.** `=` also zooms in. |
| A number key | Open that numbered place in the square | **Doesn't match.** |
| 9 | Show more places when the square has more than seven | **Doesn't match.** |
| 8 | Show the previous places | **Doesn't match.** |
| Ctrl + / | Show the list of shortcuts | **Doesn't match.** |

Other keys in Wayline: `/` focuses the search box, Escape closes the open panel (first the search suggestions if they are open, then the place page, then the list; it works wherever focus is, and leaves the map's zoom as it was), Shift+F10 or the menu key opens the map menu for the middle of the map, Left and Right arrows move between place tabs, Up and Down arrows reorder route stops.

**Not confirmed:** everything else in Google's Ctrl+/ dialog, whether `?` also opens it, and keys for tilting, rotating or Street View. Google's developer docs say people tilt and rotate vector maps with Shift and the arrow keys or Shift and a mouse drag ([Vector map docs][dev-vector]).

## Step-free access

| Google Maps | Source | Wayline today |
|---|---|---|
| Transit directions: Options > Routes > "Wheelchair accessible". | [Accessibility help (computer)][hc-a11y] | **Matches.** "Wheelchair accessible" route preference for transit, sent to MOTIS as a wheelchair walking profile ([motis.ts](../../src/motis.ts)). |
| Android, some countries: Settings > App & display > "Emphasize accessibility info" puts a wheelchair icon on places. Tapping it shows entrance, restroom, seating, parking and lift details. Each detail has a definition; for example an accessible entrance is about 1 m wide with no steps, or has a ramp. | [Accessibility help (Android)][hc-a11y-android] | **Partly.** Wheelchair access shown on place pages from OpenStreetMap's `wheelchair` tag. No per-detail breakdown. |
| This launched as "Accessible Places" in May 2020, built from crowd-sourced answers. | [Google blog, May 2020][blog-accessible] | |
| People add accessibility details from About > Edit features, or in the accessibility part of a review. | [Accessibility help (Android)][hc-a11y-android] | **Partly.** Place questions can ask about wheelchair access. |
| **Not confirmed:** whether the web shows the accessible-places icons. | | |

## Sources

All checked 2026-12-12.

- Google Help Center: [Accessibility help (computer)][hc-a11y] (the older address [answer/1610636][hc-a11y-old] shows the same page), [Accessibility help (Android)][hc-a11y-android]
- Google developer docs: [Vector map docs][dev-vector]
- Google blog: [Accessible places, May 2020][blog-accessible]

[hc-a11y]: https://support.google.com/maps/answer/6396990
[hc-a11y-old]: https://support.google.com/maps/answer/1610636
[hc-a11y-android]: https://support.google.com/maps/answer/6396990?hl=en&co=GENIE.Platform%3DAndroid
[dev-vector]: https://developers.google.com/maps/documentation/javascript/vector-map
[blog-accessible]: https://blog.google/products-and-platforms/products/maps/wheelchair-accessible-places-google-maps/
