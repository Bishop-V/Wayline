# Contributions and editing

How people fix and add to Google Maps. Wayline's edits go to OpenStreetMap instead, so the flows differ in where data goes, but newcomers will expect similar steps. Checked 2026-12-12.

## Editing a place

| Google Maps | Source | Wayline today |
|---|---|---|
| Sign in, open the place, choose "Suggest an edit", then the thing to change. Several things can be changed at once. Fields: name, category, hours, phone, website, location (address, pin, or spot inside a bigger venue), "closed or not here", and EV connectors. Only in some countries. | [Suggest an edit help (computer)][hc-edit] | **Partly.** Guided place editor for details, hours and pin moves; one-tap place questions; places that serve food or drink also get a Menu link field (`website:menu`); "Add a detail" offers the extra details that fit the type of place, from the OpenStreetMap editors' shared presets; signed-in OpenStreetMap users save straight to OpenStreetMap, others file a Note ([contributions.md](../contributions.md), [place-editor.ts](../../src/place-editor.ts)). Android ([ContributeUi.kt](../../android/app/src/main/kotlin/io/github/bishop_v/wayline/ui/ContributeUi.kt)) and iOS ([ContributeUi.swift](../../ios/App/UI/ContributeUi.swift)) also support OpenStreetMap sign-in, `Suggest an edit` on place sheets, one-tap questions, and public Notes. |
| If you know something is wrong but not the right value, choose "Don't know, but this is incorrect". Adding a photo helps the check. | [Suggest an edit help (computer)][hc-edit] | **Matches.** Report a data problem files an OpenStreetMap Note. |
| A renamed or replaced business: mark the old one permanently closed and add the new one as a missing place. | [Suggest an edit help (computer)][hc-edit] | **Not checked.** |
| Features and services (for example wheelchair access or payment types) can only be edited in the phone app: About > Features > Edit features, each set to True, False or Unsure. | [Suggest an edit help (computer)][hc-edit] | **Doesn't match.** The web editors can change any detail, including features and services. |
| Wrong pin or address: Suggest an edit > "Wrong pin location or address"; if the address doesn't come up in search, Menu > Edit the map. If the road is missing, add the road first. | [Wrong pin help][hc-pin] | **Matches.** "Move pin" in the guided editor. The full editor, for roads that are missing, is off on the live map for now. |
| Every edit is checked by Google before it shows. | [Suggest an edit help (computer)][hc-edit] | **Won't match:** OpenStreetMap saves edits straight away with no review first; that is how OpenStreetMap works. Notes wait for a mapper. |
| **Wayline-specific rule:** "Describe your change" starts empty and must be written by the person, in all save flows. | | PR #47. |

## Adding a place

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: search the address, then click "Add a missing place". The place becomes public once added, within an eligibility policy. | [Add a place help][hc-add-place] | **Matches.** "Add a missing place" in the web map menu and on Android and iOS (from the `Contribute` tab or a dropped pin) walks newcomers through adding a place in plain language with nearby duplicate checks. |
| **Not confirmed:** which fields a new place requires. | | |

## Roads

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: Menu > Edit the map > Add or fix a road. To fix one, select it, check the selected stretch, choose what's wrong, then Done. To add one, click "Add road", drag from start to end, then give its name and type. Roads can be marked private. | [Road edits help (computer)][hc-roads] | **Partly.** The full map editor ("Edit the map", right-click "Edit the map here", or `#edit=z/lat/lon`) edits any feature, draws lines and areas, with undo, warnings and a review before saving ([src/editor](../../src/editor), PR #43). It is off on the live map for now, because it can only save to OpenStreetMap's test server; `?osm=test` turns it on. Marked W.I.P. |
| Android: Contribute > Update road. Report wrong or missing names, one-way errors, badly drawn roads, closures, roads that don't exist, or draw a missing road point by point. | [Road edits help (Android)][hc-roads-android] | **Not checked.** |

## Reviews and photos

| Google Maps | Source | Wayline today |
|---|---|---|
| Reviews are public with the writer's name; no anonymous reviews. Edit or delete from Contribute > View your profile > See all reviews. Removed reviews don't come back. | [Reviews help (Android)][hc-reviews-android] | **Won't match:** reviews and photos live in open services instead of a Wayline account. Reviews from Mangrove. Photos go to Wikimedia Commons under the visitor's own account, from Wayline or on Commons' own upload page. |
| Banned content includes fake or paid reviews, harassment, hate, personal information, explicit material, ads and off-topic rants. Breaking the rules can lead to removal or suspension, and there is an appeal process. | [Contribution policy][hc-policy] | **Won't match:** Mangrove, Commons and OpenStreetMap each have their own rules. |

## Seeing your edits

| Google Maps | Source | Wayline today |
|---|---|---|
| Android: Contribute > View your profile > Edits. Each edit is Pending, Accepted or Not accepted. You can't cancel a submitted edit, and an accepted edit may take time to show. The list is private. | [Edit status help][hc-edit-status] | **Doesn't match.** OpenStreetMap shows a person's changesets on their profile. |
| Android's Contribute tab offers tasks: places to review, photos to add, questions to answer, missing details and facts to check. | [Contribute help][hc-contribute] | **Partly.** Web, Android, and iOS ask one-tap place questions one thing at a time ([type-questions.ts](../../src/type-questions.ts), `PlaceQuestionPicker`); the mobile `Contribute` tab lists nearby questions, `Add a missing place`, and public notes. |

## Local Guides

Google rewards contributions with points and levels ([Local Guides points help][hc-points]):

| Contribution | Points |
|---|---|
| Review | 10, plus 10 more if over 200 characters |
| Rating | 1 |
| Photo | 5 |
| Video | 7 |
| Edit | 5 |
| Place added | 15 |
| Road added | 15 |
| Fact checked | 1 |

Levels run from 1 (0 points) to 10 (100,000 points); the badge starts at level 4. Points can take a day to update and drop if content is removed. **Doesn't match.** Wayline has no points; if it adds any, avoid rewarding volume over accuracy.

## Sources

All checked 2026-12-12.

- Google Help Center: [Suggest an edit help (computer)][hc-edit], [Wrong pin help][hc-pin], [Add a place help][hc-add-place], [Road edits help (computer)][hc-roads], [Road edits help (Android)][hc-roads-android], [Reviews help (Android)][hc-reviews-android], [Contribution policy][hc-policy], [Edit status help][hc-edit-status], [Contribute help][hc-contribute], [Local Guides points help][hc-points]

[hc-edit]: https://support.google.com/maps/answer/7084895?co=GENIE.Platform%3DDesktop&hl=en
[hc-pin]: https://support.google.com/maps/answer/10010575?hl=en&co=GENIE.Platform%3DDesktop
[hc-add-place]: https://support.google.com/maps/answer/6320846?hl=en&co=GENIE.Platform%3DDesktop
[hc-roads]: https://support.google.com/maps/answer/10271004?hl=en&co=GENIE.Platform%3DDesktop
[hc-roads-android]: https://support.google.com/maps/answer/10271004?hl=en&co=GENIE.Platform%3DAndroid
[hc-reviews-android]: https://support.google.com/maps/answer/6230175?hl=en-GB&co=GENIE.Platform%3DAndroid
[hc-policy]: https://support.google.com/contributionpolicy/answer/7400114?hl=en
[hc-edit-status]: https://support.google.com/maps/answer/7055486?hl=en&co=GENIE.Platform%3DAndroid
[hc-contribute]: https://support.google.com/maps/answer/6304221?hl=en&co=GENIE.Platform%3DAndroid
[hc-points]: https://support.google.com/maps/answer/6225851?hl=en&co=GENIE.Platform%3DAndroid
