# Account button and profile picture

Where Google Maps puts signing in and the account, and what it shows for the signed-in person. Checked 2026-12-21.

## Signing in (web)

| Google Maps | Source | Wayline today |
|---|---|---|
| On a computer, signing in starts from **Sign in** at the top right of the map. | [Sign in help][hc-sign-in] | **Matches.** **Sign in** at the top right opens the Account dialog when the server runs Wayline accounts; the button stays hidden on servers without them ([account.ts](../../src/account.ts), [account.css](../../src/account.css)). It used to sit in Menu → Account. On a phone-sized screen it is a person icon at the right end of the search field. |
| Signed in, the same corner shows the person's profile picture, or their initial when they have no picture. Clicking it opens the account menu, with Sign out and switching accounts. | [Sign in help][hc-sign-in] | **Partly.** The corner shows the account's picture: the first letter of its name on a colour, or, if the person chooses it, the picture on their linked OpenStreetMap profile. Clicking it opens the Account dialog, with Sign out. Wayline has one account per browser, so there is no account switching. |
| The profile picture is the Google Account's picture, which other people can see in Google products. | [Sign in help][hc-sign-in] | **Won't match:** privacy. A Wayline account's picture is shown to nobody but its owner, Wayline stores no image, and the server keeps only the choice between the letter and the OpenStreetMap picture. Uploading a picture to the server isn't offered, so a small server never holds people's photos. |

## Sources

All checked 2026-12-21.

- Google Help Center: [Sign in help][hc-sign-in]

[hc-sign-in]: https://support.google.com/maps/answer/2803351
