# Vericode for Thunderbird

Vericode is a Thunderbird add-on that spots verification codes (one-time login codes, OTP) in new emails, shows a notification, and copies the code with one click — or automatically. Detection runs locally; nothing is sent to a server. 中文验证码邮件同样适用。

**[Install from Thunderbird Add-ons](https://addons.thunderbird.net/thunderbird/addon/thunderbird-vericode/)**

Requires Thunderbird 137 or later.

## Features

- **Automatic Detection**: Monitors incoming emails and uses intelligent algorithms to detect verification codes
- **Smart Context Analysis**: Uses both regular expressions and keyword context to accurately identify verification codes
- **System Notifications**: Displays system notifications when verification codes are detected
- **One-Click Copy**: Click notifications to copy verification codes to clipboard, or enable auto-copy
- **Highly Customizable**: Configure regex patterns, keywords, exclusion rules, and notification settings
- **Test Area**: Built-in testing area to validate your configuration before using
- **Privacy-Focused**: Runs entirely locally with no data transmission to external servers

## How to Use

### Basic Usage

1. After installing the add-on, it will automatically detect verification codes in received emails
2. When a verification code is detected, a system notification will appear with the sender name and the detected code
3. Click the notification to copy the verification code to your clipboard
4. You can then paste the verification code wherever needed

### Settings Configuration

1. Open Thunderbird
2. Click Menu -> Add-ons and Themes
3. Find Vericode
4. Click the "Options" button

![Vericode settings page, with detection and automatic copying enabled](docs/images/settings.png)

Changes save automatically. Switches and selections apply immediately; text fields save after a short pause or when you leave the field. Check the status at the top of the page to confirm a change was saved. Invalid patterns or values stay in the editor without replacing the last saved version; other valid settings can still be changed.

Common controls appear first. Expand **Detection rules** or **Exclusions** to edit advanced settings. **Restore defaults** asks for confirmation before replacing your rules.

### Available Settings

#### Basic Settings
- **Detect verification codes**: Turn the plugin on/off.
- **Automatically copy codes**: Copy codes to the clipboard without clicking a notification.
- **Clear notifications after**: Time in seconds before the extension clears a notification (0 disables automatic clearing). The operating system controls on-screen banner duration.

#### After Copying a Code

Choose what happens **After copying a code**, separately from automatic copying:

- **Leave email unchanged** (default): Copy the code without moving the email.
- **Archive email**: Archive the email using Thunderbird's configured archive settings.
- **Move email to Trash**: Move the email to the Trash folder of its own account. This does not use the account's delete command or permanently delete the email.

The selected action runs only after a successful copy, whether you click a notification or enable automatic copying. A failed copy never moves the email. If the action fails, a notification explains the failure; the code remains copied and no delete fallback is attempted.

This feature requires the `messagesMove` permission. For server-backed accounts, archiving or moving to Trash may also synchronize the change to other devices. Configure an archive destination in Thunderbird before choosing Archive.

#### Detection Configuration
- **Regex patterns**: Define regular expressions to match verification codes
  - Default patterns match 4–8 digit numbers and 4–8 character codes containing both letters and digits
  - The defaults recognize grouped digits and letter-only codes when a nearby label, instruction or expiry sentence identifies the code
  - Each pattern has a priority (lower numbers = higher priority)
- **Verification keywords**: Words that help identify verification code context
  - Default includes: code, verif, login, authentication, password, 验证, 登录, 驗證碼, 登入, etc.
  - With default settings, keywords alone cannot turn a nearby number into a code. Custom rules can use two distinct keywords, or one if the list contains only one.
- **Test Area**: Paste sample email text to test your configuration

Saved keyword and regex lists are preserved. If you previously saved numeric-only patterns, add a mixed letter-digit pattern such as `\b(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{4,8}\b` to enable those codes. Add `authentication` and `password` to an older keyword list for one-time password emails.

#### Exclusion Rules
- **Excluded email addresses**: Vericode checks this list before requesting the message body. If the list is enabled, it skips messages from listed senders and messages whose sender cannot be verified.
  - Example: `noreply@bank.com, marketing@company.com`
- **Exclusion regex patterns**: Skip emails matching certain content patterns
  - Example: `.*promotional.*` to exclude promotional emails
  - One pattern per line

An exact Russian subject such as `Ваш код – 0482` can be checked before the message body is available. The configured code patterns still apply. Content exclusions require a readable body, even for an exact subject.

### Testing Your Configuration

1. In the settings page, open **Test your settings** below the configuration
2. Paste the subject on the first line and the message body below it. Leave the first line blank for a body-only sample.
3. Click the "Test" button
4. The results will show:
   - Whether a code was detected
   - Which regex pattern matched
   - Which keywords were found
   - Any exclusion reasons

![Vericode test panel showing that 482913 was detected in a sample email](docs/images/test-panel.png)

**Important**: The test area now uses the **exact same algorithm** as the actual detection, ensuring your tests accurately reflect real behavior.

## How Detection Works

The plugin uses a deterministic, explainable process:

1. **Keyword Detection**: Scans email subject and content for verification-related keywords, including Traditional Chinese forms
2. **Pattern Matching**: Applies regex patterns to find potential verification codes
3. **Delivery Evidence**: Grades each candidate by how it is presented, not only by distance:
   - an explicit label beside the value (`verification code is`, `OTP:`, `验证码：`, `您的登入驗證碼為`) outranks a merely closer unrelated number
   - a generic label (`code:`, `password:`, `token:`) is weak evidence and never bypasses address, phone, postal or amount exclusions
   - a localized label such as `認証コード` or a short expiry sentence immediately after the code can identify a value even without English keywords
4. **Candidate Filtering**: Rejects street-address, postal-code, phone-number, date, amount and account-suffix matches. A value inside a link is dropped only for that occurrence; if the same code also appears in the text, it is still found
5. **Context Requirement**: Default rules ignore quoted lines starting with `>` and reject numbers supported only by keyword proximity
6. **Selection**: Default rules skip a message when different values tie for the strongest evidence. Custom rules use keyword distance and pattern priority to break ties.
7. **Exclusion Filtering**: Applies sender and content-based exclusion rules

Every extraction can report which rule accepted the value (`extractWithEvidence`), so detection remains explainable rather than a black box.

## Privacy Statement

- This plugin runs locally only and does not send any data to external servers
- The plugin only reads email content for verification code detection and does not store or transmit your email content
- All settings are saved in local browser storage
- No telemetry or analytics are collected

## Development

### Manual install

#### From Source Code

1. Download or clone this repository to your local machine
2. Open Thunderbird
3. Click Menu -> Add-ons and Themes
4. Click the gear icon and select "Install Add-on From File..."
5. Browse to the root directory of this project and select the `manifest.json` file
6. Confirm the installation

#### From Released Version

1. Go to the [releases page](https://github.com/shiquda/thunderbird-vericode/releases)
2. Download the latest `.xpi` file
3. Open Thunderbird
4. Click Menu -> Add-ons and Themes
5. Click the gear icon and select "Install Add-on From File..."
6. Select the downloaded `.xpi` file
7. Confirm the installation

### Building from Source

1. Clone this repository
2. Run `pnpm install` to install the dependencies
3. Run `pnpm run build` to pack the plugin into a `.xpi` file
4. Run `pnpm test` to check code detection against regression examples

### Benchmarking detection

`pnpm test` runs offline. To compare detection changes on [OTPBench](https://github.com/samzong/otpx/tree/c657d13528e19b6af40830bcadd02e62d3ecd723/bench), install [uv](https://docs.astral.sh/uv/) and run from the repository root:

```sh
pnpm benchmark:download
pnpm benchmark dev
pnpm benchmark test
pnpm benchmark train
pnpm benchmark test --flat
```

Only the first command requires network access. It downloads the pinned generator and templates, checks the archive, and builds 24,000 synthetic messages with seed `2026`. The generated JSONL files stay in `benchmark/data/`, outside Git and the extension package. The scoring script uses Node.js and the local detection core. It never reads your inbox.

Use `dev` (3,600 messages) while editing rules. Compare the same split before and after a change. `test` (6,000) and `train` (14,400) use different source projects. All three splits have been evaluated during development and can reuse translated phrases. A score here does not predict performance on a real inbox.

The report breaks down exact matches by language, code format and negative example type. Recall counts correct codes among positive messages. Precision counts correct codes among all detections, including wrong values. The false-positive rate counts detections on negative messages. Leading zeros and case matter; spaces and hyphens between digits in the expected code are ignored. Use the reported IDs to inspect failures in the matching JSONL file and add focused regressions to `tests/verification-core.test.js`.

The HTML conversion keeps visible text nodes on separate lines. `--flat` collapses body whitespace to test sensitivity to layout. Neither mode reproduces Thunderbird's HTML conversion exactly.

### Architecture

The codebase uses a modular architecture:

- `lib/verification-core.js`: Shared verification logic used by all components
- `background.js`: Handles email monitoring and notifications
- `options/`: Settings UI and testing functionality
- `manifest.json`: Extension configuration

This ensures the testing area and actual detection use identical algorithms.

## Changelog

### Recent Improvements

- ✅ **Fixed regex case sensitivity bug**: Test area now matches production behavior exactly
- ✅ **Unified detection algorithm**: Single source of truth eliminates inconsistencies  
- ✅ **Enhanced testing**: Built-in test area validates configurations accurately
- ✅ **Improved exclusion rules**: Better sender and content filtering
- ✅ **Code optimization**: Reduced duplication and improved maintainability

## To Do

- [x] Add an option to enable automatically copy the code to clipboard
- [x] Refine the regex
- [x] Refine the notification interaction
- [x] Customize regex and keywords
- [x] Add exclusion rules
- [x] Add a CI to build the plugin to the release page when tag is created
- [x] Fix test area consistency with actual detection
- [ ] Verification/Activation URL support

## Troubleshooting

### Common Issues

1. **Codes not detected**: Use the test area to check keyword matches and patterns. Previously saved keyword and regex lists do not automatically pick up new defaults.
2. **Wrong codes detected**: Adjust regex patterns and priorities in settings
3. **Too many false positives**: Add exclusion rules or stricter regex patterns
4. **Test area shows different results**: This should no longer happen after recent fixes

### Getting Help

If you encounter issues:
1. Use the test area to validate your configuration
2. Check the browser console for error messages
3. [Open an issue](https://github.com/shiquda/thunderbird-vericode/issues) with sample email content (remove sensitive information)

## License

MIT

## Contributing

Issues and pull requests are welcome! When contributing:

1. Test your changes using the built-in test area
2. Ensure the same algorithm is used across all components
3. Include relevant test cases for new features
