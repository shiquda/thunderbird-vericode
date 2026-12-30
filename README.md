# Vericode for Thunderbird

[![Average daily users on Thunderbird Add-ons](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Faddons.thunderbird.net%2Fapi%2Fv4%2Faddons%2Faddon%2Fthunderbird-vericode%2F&query=%24.average_daily_users&label=daily%20users&logo=thunderbird&logoColor=white&color=0969da)](https://addons.thunderbird.net/thunderbird/addon/thunderbird-vericode/)
[![Latest GitHub release](https://img.shields.io/github/v/release/shiquda/thunderbird-vericode?logo=github&label=release&color=0969da)](https://github.com/shiquda/thunderbird-vericode/releases/latest)
[![License](https://img.shields.io/github/license/shiquda/thunderbird-vericode?color=167661)](LICENSE)

![Vericode finds 482913 in a new email. Click the notification to copy the code, or turn on automatic copying. Detection runs on your device.](docs/images/vericode-teaser.png)

[Install from Thunderbird Add-ons](https://addons.thunderbird.net/thunderbird/addon/thunderbird-vericode/) · [Download the latest XPI](https://github.com/shiquda/thunderbird-vericode/releases/latest) · [What's new](CHANGELOG.md)

Requires **Thunderbird 137 or later**. The store may offer an earlier version while an update is under review. To install the GitHub release, download the `.xpi` and choose **Add-ons and Themes → gear icon → Install Add-on From File…** in Thunderbird.

## Turn on automatic copying

**Automatic copying is off by default.** Click a Thunderbird notification to copy the code without opening the email. Vericode leaves the email in place unless you choose a [post-copy action](#choose-what-happens-after-a-match).

To copy codes as soon as they arrive, open **Add-ons and Themes → Vericode → Options** in Thunderbird. Under **General**, keep **Detect verification codes** on and check **Automatically copy codes**. The change saves automatically. Each new code replaces the current clipboard contents.

## Try it without waiting for an email

Open **Add-ons and Themes → Vericode → Options**. Under **Test your settings**, paste this example and click **Test**:

```text
Your verification code is 482913. Use this code to verify your login.
```

You should see `482913` and the matching rule. For a full email, paste the subject on the first line and the body below it. Leave the first line blank to test a body alone.

<img src="docs/images/test-panel.png" width="560" alt="Vericode finds 482913 in the sample and shows the matching six-digit pattern">

## What gets copied

Vericode 0.2.0 uses nearby labels, instructions and expiry notices to tell a sign-in code from other numbers. Here are examples with the default settings:

| Incoming text | Clipboard result |
| --- | --- |
| `認証コードは 017492 です。` | `017492` |
| `验证码：０３０８１７` | `030817` |
| `Dein Sicherheitscode lautet: 873-159.` | `873159` |
| `Your authentication code is 4a9b2k.` | `4a9b2k` |
| `Meeting ID: 244 7677 2090. Passcode: 617389.` | No notification or copy |

The default rules skip quoted lines starting with `>` and leave the clipboard alone when different codes have equally strong evidence. Detection can still make mistakes. Keep click-to-copy enabled if you want to check the code first.

## Choose what happens after a match

**Clear notifications after** controls when Vericode clears a notification, not how long your operating system shows the banner. Set it to `0` to turn off automatic clearing.

**After copying a code** applies to both click-to-copy and automatic copying:

| Setting | After a successful copy |
| --- | --- |
| Leave email unchanged (default) | Keep the message where it is. |
| Archive email | Use the account's Thunderbird archive settings. Configure an archive destination first. |
| Move email to Trash | Move the message to its own account's Trash folder without permanently deleting it. |

If copying fails, the email stays put. If the move fails, the code stays on the clipboard and Vericode reports the problem. On server-backed accounts, moves may sync to your other devices.

<details>
<summary>See settings with automatic copying and archiving enabled</summary>

<img src="docs/images/settings.png" width="560" alt="Vericode options with automatic copying on, a 15-second notification timeout and Archive email selected">

</details>

## Fix a missed code or an unwanted match

- **Missing a code?** Try a redacted sample in **Test your settings**. Under **Detection rules**, check whether a saved pattern limits matches to digits. Updates preserve custom lists. **Restore defaults** asks before replacing your rules.
- **Getting unwanted notifications?** Under **Exclusions**, enter sender addresses separated by commas, or add one content regex per line. Sender exclusions run before Vericode requests the body. If a sender list is active and the address cannot be verified, Vericode skips the message. Content exclusions require a readable body, even when the subject contains the code.
- **Writing a custom rule?** Lower pattern numbers have higher priority. A clear delivery label can be enough on its own. For proximity matches, custom rules need two distinct keywords, or one if the list contains only one. Changes save automatically.

[Report a detection issue](https://github.com/shiquda/thunderbird-vericode/issues/new) with your Thunderbird and Vericode versions, the expected result and what the test panel found. Replace real codes, names, addresses and links with fictional ones. Keep the original line breaks and digit grouping.

## Privacy and permissions

Vericode reads new mail locally. It does not upload messages, keep a message history or collect analytics. Settings are stored locally. Codes can appear in system notifications and on the system clipboard, so check your device's notification previews and clipboard history if you share a screen or device.

The [manifest](manifest.json) requests access to read messages, show notifications, write to the clipboard and save settings. Account and message-move access lets Vericode find the right Trash folder and archive or move mail when you choose those options.

## Development

Clone the repository and run these commands from its root with Node.js and pnpm 8:

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm build
```

The build writes `dist/thunderbird-vericode-<version>.xpi`. The [new-mail listener](background.js) and [settings panel](options/options.js) share the [detection core](lib/verification-core.js). For a rule change, add a positive example and a similar non-code message to the [regression tests](tests/verification-core.test.js). Run the tests offline, then try both examples in Thunderbird.

### Benchmark detection across languages

Install [uv](https://docs.astral.sh/uv/) for the download step. The [download script](benchmark/download.py) verifies a pinned [OTPBench](https://github.com/samzong/otpx/tree/c657d13528e19b6af40830bcadd02e62d3ecd723/bench) archive and generates 24,000 synthetic emails in 30 languages with seed `2026`. The JSONL files stay in `benchmark/data/`, outside Git and the XPI.

```sh
pnpm benchmark:download
pnpm benchmark dev
pnpm benchmark test
pnpm benchmark train
pnpm benchmark test --flat
```

Only the download step needs network access. The [scorer](benchmark/run.mjs) runs the local core against the generated files, never your inbox. Use `dev` (3,600 messages) while editing. Compare the same split before and after a change. `test` (6,000) and `train` (14,400) use different source projects. All three splits have been evaluated during development and can share translated phrases.

The report groups results by language, code format and negative example type. **Recall** counts exact matches among positive messages. **Precision** counts exact matches among all detections, including wrong codes. **False-positive rate** counts detections among negative messages. Leading zeros and case matter. The scorer removes spaces and hyphens between digits in expected codes. Look up error IDs in the corresponding JSONL file.

The HTML conversion separates visible text nodes with newlines. `--flat` collapses body whitespace to test sensitivity to layout. Neither mode reproduces Thunderbird's rendering exactly, and these scores do not predict accuracy in your inbox.

## License

[MIT](LICENSE)
