# Settings, history, Timeline and offline maps

Settings people expect, what Google Maps remembers about them, and how its offline maps work. Checked 2026-12-12.

## Units, theme and language

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: click the scale bar at the bottom right to switch between miles and kilometres. Android: Settings > Navigation > Distance units (Automatic, Kilometres, Miles). | [Directions help (computer)][hc-dir], [Directions help (Android)][hc-dir-android] | **Matches.** Distance units (Automatic, Kilometres, Miles) can be set in Settings or Directions > Options, or toggled by clicking the scale bar, and stay synced across routes, search distances, measurements and the scale bar ([distance-units.ts](../../src/distance-units.ts), [map-scale.ts](../../src/map-scale.ts)). |
| Android theme: Settings > App & display > Theme (light, dark or same as device). Navigation colours: Day, Night or Automatic. | [Dark theme help][hc-dark] | **Matches.** Settings > Appearance (System, Light, Dark), and a 24-hour clock option. |
| Web: Menu > Language. Map labels stay in the local language; place information follows your chosen language. The region is changed from the bottom right of the map. | [Language help][hc-language] | **Doesn't match.** Language is listed in the menu as "Coming soon". |

## History and privacy

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: Menu > Maps history lists past searches and views. Remove entries one by one, by date range, or all at once. This doesn't touch Timeline. | [Maps history help][hc-history] | **Partly.** Recent searches and recently viewed places stay in the browser. Check whether each can be removed one by one and all at once. The About dialog says what leaves the browser. |
| Android: profile picture > Turn on Incognito mode. While it's on, there is no search history, Timeline, saved places, offline maps, contributions or notifications. | [Incognito help][hc-incognito] | **Won't match:** Nothing is sent to an account by default, so there's less need for an incognito switch. |
| A "Your data in Maps" page gathers Location History, Web & App Activity and auto-delete settings (3 or 18 months, as of 2021). | [Google blog, Feb 2021][blog-data] | **Doesn't match.** |
| Ask Maps personalises answers from Maps history, saved places, reviews and search history when "Personalized recommendations" is on. Its chats can be deleted. | [Ask Maps data help][hc-ask-data] | **Doesn't match.** No AI features. |

## Timeline

| Google Maps | Source | Wayline today |
|---|---|---|
| Timeline (once called Location History) is now stored on each phone, off until you turn it on, with an optional encrypted backup to Google for moving to a new phone. | [Timeline help][hc-timeline] | **Won't match:** no Timeline. It would mean tracking where people go. |
| Timeline is not available in Maps on a computer. Everything can be deleted through My Google Activity; deleting part of it needs the phone app. | [Timeline help][hc-timeline] | |
| Each device keeps its own Timeline. | [Google Account help][hc-timeline-devices] | |
| The move happened from December 2024, with about six months to keep old data before it was deleted; the web Timeline was removed. | [9to5Google, Dec 2024][9to5-timeline] | |

## Offline maps (Android)

| Google Maps | Source | Wayline today |
|---|---|---|
| Download from a place (More > Download offline map) or from profile > Offline maps > Select your own map, then adjust the box. | [Offline maps help (Android)][hc-offline] | **Partly.** **Offline maps** in the web menu lists the areas the server offers, the ones around the map first, and people can keep several ([offline.ts](../../src/offline.ts)). There is no box to adjust, and the phone apps have no downloads yet. |
| Downloads update themselves on Wi-Fi when they are within 15 days of expiring; there is an auto-update setting. Maps can be renamed, deleted or updated. | [Offline maps help (Android)][hc-offline] | **Partly.** The menu shows when an area has an update and how much it downloads; each one is updated or removed by itself. Nothing downloads without being asked. |
| Offline, driving directions work only when the whole route is inside the downloaded area, with no traffic or alternative routes. Transit, cycling and walking directions don't work offline. | [Offline maps help (Android)][hc-offline] | **Partly.** Directions need the server; offline covers browsing the map, search and place pages. |
| Downloads last a year and the app shows each map's expiry date. Searching for businesses and addresses inside the area works offline. Reported by BGR in October 2026, not on Google's page. | [BGR, Oct 2026][bgr-offline] | **Partly.** |
| Offline maps aren't offered in some regions. | [Offline maps help (Android)][hc-offline] | **Not checked.** |

## Sources

All checked 2026-12-12.

- Google Help Center: [Directions help (computer)][hc-dir], [Directions help (Android)][hc-dir-android], [Dark theme help][hc-dark], [Language help][hc-language], [Maps history help][hc-history], [Incognito help][hc-incognito], [Ask Maps data help][hc-ask-data], [Timeline help][hc-timeline], [Google Account help][hc-timeline-devices], [Offline maps help (Android)][hc-offline]
- Google blog: [Feb 2021][blog-data]
- News: [9to5Google, Dec 2024][9to5-timeline], [BGR, Oct 2026][bgr-offline]

[hc-dir]: https://support.google.com/maps/answer/144339?hl=en&co=GENIE.Platform%3DDesktop
[hc-dir-android]: https://support.google.com/maps/answer/144339?hl=en&co=GENIE.Platform%3DAndroid
[hc-dark]: https://support.google.com/maps/answer/10189433?hl=en
[hc-language]: https://support.google.com/maps/answer/63471?hl=en&co=GENIE.Platform%3DDesktop
[hc-history]: https://support.google.com/maps/answer/3137804?hl=en
[hc-incognito]: https://support.google.com/maps/answer/9430563?hl=en&co=GENIE.Platform%3DAndroid
[hc-ask-data]: https://support.google.com/maps/answer/16833938
[hc-timeline]: https://support.google.com/maps/answer/14169818
[hc-timeline-devices]: https://support.google.com/accounts/answer/14200149
[hc-offline]: https://support.google.com/maps/answer/6291838?hl=en&co=GENIE.Platform%3DAndroid
[blog-data]: https://blog.google/products-and-platforms/products/maps/tips-to-control-your-maps-experience/
[9to5-timeline]: https://9to5google.com/2024/12/11/google-maps-on-device-timeline/
[bgr-offline]: https://www.bgr.com/2271670/how-long-offline-google-maps-last/
