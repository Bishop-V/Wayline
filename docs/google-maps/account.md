# Account button and profile picture

Where Google Maps puts signing in and the account, and what it shows for the signed-in person. Checked 2026-12-21.

## Signing in (web)

| Google Maps | Source | Wayline today |
|---|---|---|
| On a computer, signing in starts from **Sign in** at the top right of the map. | [Sign in help][hc-sign-in] | **Matches.** **Sign in** at the top right opens the Account dialog when the server runs Wayline accounts; the button stays hidden on servers without them ([account.ts](../../src/account.ts), [account.css](../../src/account.css)). It used to sit in Menu → Account. On a phone-sized screen it is a person icon at the right end of the search field. |
| Signed in, the same corner shows the person's profile picture, or their initial when they have no picture. Clicking it opens the account menu, with Sign out and switching accounts. | [Sign in help][hc-sign-in] | **Partly.** The corner shows the account's picture, or the first letter of its name on a colour. Clicking it opens the account menu under it. Wayline has one account per browser, so there is no account switching. |
| The account menu (desktop web) is a card under the picture: a large picture with a pencil to change it, the name and the account's address, a "Manage your … Account" button, "Add another account", "Sign out", and small Privacy Policy and Terms links at the bottom, with a close button. Seen in Ash's screenshot, 2026-12-21. | [Observations](observations/controls.md#account) | **Partly.** The same order: picture with a pencil, name and `@username`, **Account settings**, **Sign out**, and a small **Privacy** link to About this map ([account.ts](../../src/account.ts)). No "Add another account" (one account per browser) and no terms link (Wayline has no terms). **Account settings** and the pencil open a page of Wayline's own with Profile, Connected accounts, Synced lists, and Sign-in and security ([account-settings.ts](../../src/account-settings.ts)). |
| People can upload a profile picture for their account. | [Sign in help][hc-sign-in] | **Partly.** **Change picture** in the account settings, under Profile, to **Upload a picture** or copy the linked OpenStreetMap profile's picture. |
| The profile picture is the Google Account's picture, which other people can see in Google products. | [Sign in help][hc-sign-in] | **Won't match:** privacy. A Wayline account's picture is shown to nobody but its owner until they write a review in Wayline, which tells them first; then it shows with their reviews. The server keeps only its own small copy, with no metadata from the original. |

## Sources

All checked 2026-12-21.

- Google Help Center: [Sign in help][hc-sign-in]

[hc-sign-in]: https://support.google.com/maps/answer/2803351
