![Logo](admin/go-eCharger.png)

# ioBroker.go-eCharger

## Versions

![Beta](https://img.shields.io/npm/v/iobroker.go-e-charger.svg?color=red&label=beta)
![Stable](https://iobroker.live/badges/go-e-charger-stable.svg)
![Installed](https://iobroker.live/badges/go-e-charger-installed.svg)

[![NPM](https://nodei.co/npm/iobroker.go-e-charger.png?downloads=true)](https://nodei.co/npm/iobroker.go-e-charger/)

## ioBroker adapter for go-e Charger EV wallboxes

This adapter integrates one or more go-e Charger wallboxes into your ioBroker home automation. It cyclically polls each wallbox via its local HTTP API, provides all relevant data as ioBroker states, and lets you control charging directly from your smart home.

## Changelog - OLD CHANGES
## 1.12.0 (2026-11-23)

- (typhosj) ChargeManager: the automatic 1-/3-phase switching now keeps a real gap between switching up and switching back down - for a 16 A wallbox both thresholds used to be the same value
- (typhosj) ChargeManager: the automatic phase switching no longer switches down to one phase when the surplus would not be enough for one-phase charging either, waits 1 minute before switching up and 3 minutes before switching down, and never switches again before the charger's own minimum time between two switches has passed - every switch costs the charger a pause, and on some firmware versions it hangs in that pause
- (typhosj) ChargeManager: a three-phase charge whose surplus no longer carries three phases but still carries one now switches down to one phase instead of being stopped - the shutdown delay ran out before the 3-minute down dwell, so the charge stopped and restarted on one phase instead
- (typhosj) the phase count is no longer switched while the charger is held off - neither by the automatic switching, nor by a fixed phase mode, nor by ChargeNOW. The new phase count is planned at once without the switching dwell, sizes the charging current right away and is written right after the next charge release. A switch without a release is never needed, starts the charger's minimum time between two switches, which can then block the switch the start needs, and left the go-e hanging in "min pause duration" for hours on some firmware versions. The info log reports a phase switch when it is written to the charger, the plan only at debug level
- (typhosj) ChargeManager: before a charge starts, the automatic phase switching now plans with the start current (10 A) instead of the minimum current - a surplus between the three-phase minimum and the three-phase start (5520 to 6900 W with 8-16 A) kept the charger on three phases, where it never started, although one phase could have charged at full current
- (typhosj) ChargeManager: a charger set to its own automatic phase switching (`psm` 0) now starts the automatic phase switching from the phases it charges on, or - while it does not charge - picks the start phase from the surplus right away; it used to be switched to one phase first, and the charger's minimum time between two switches then kept a sunny start on one phase for ten minutes
- (HombachC) fixed ChargeNOW and ChargeManager never starting with the total current budget (`maxAmpTotal`) active when the charger reported car state 4 (charge finished / paused): the budget took only car states 2 and 3 as a connected vehicle, withdrew the release and logged "waiting for vehicle", and without a release the charger stays at car state 4; car state 4 now counts as a connected vehicle, as everywhere else in the adapter
- (HombachC) the maximum total charging current across all wallboxes accepts 0 (budget disabled) again in the admin page, as its label and help say; values 1-5 A are refused; it is placed next to the maximum charging current per wallbox
- (HombachC) clarified the labels and help texts of the maximum charging current per wallbox (`maxChargeCurrent`): it is the upper limit and default for each individual wallbox, not the installation fuse; a tighter per-box limit is set in the wallbox list, and the summed current is limited by the maximum total charging current

## 1.11.0 (2026-11-22)

- (HombachC) added grid meter input for ChargeManager: one signed grid power value (import positive, export negative) instead of PV generation and house consumption, with Negate, Ack-only and maximum age options (#919)
- (HombachC) added Negate options for the solar power and home power consumption objects (#919)
- (HombachC) reorganized the ChargeManager configuration page into the logical blocks surplus input, home battery and surplus control: options are placed next to the object they belong to, settings that do not apply to the selected surplus source or home battery mode are hidden, and all value fields show their unit (#919)
- (HombachC) added support for chargers without HTTP API v1 (e.g. go-e Charger CORE / PRO, firmware 60.x): they are detected automatically and read and controlled over HTTP API v2 only; HTTP error answers (e.g. 404 for a disabled API, 401/403 for probable password protection) are now logged with a hint instead of asking to verify the IP address; a charger waiting for RFID/app authorization is logged once, and the new charger option "Start transaction without RFID on API-v2-only chargers (trx=0)" (off by default) can authorize it; rejections of API v2 writes are logged with the charger's reason; car states "Initializing" and "Unknown" are no longer shown as "Error"; these chargers are no longer asked for `ast`, `cbl` and `cards` (the go-e CORE 60.4 has none of them, and unknown keys are ignored); the cause of an HTTP 400 on a go-e CORE 60.4 is unknown, and as a safety net a charger that refuses the filtered status with HTTP 400 is read without filter; every HTTP request to a charger is logged at debug level with URL, HTTP status, duration and response length (#939)
- (HombachC) a charger set to its own automatic phase switching (`psm` 0) is still switched to the fixed phase mode of the adapter on purpose - this is now logged once; `Power.EnabledPhases` shows the phases in use instead of 0 while the charger is set to automatic phase switching
- (HombachC) moved the Sentry notice near the top of README.md to satisfy the repository checker (#938)
- (HombachC) updated iobroker/testing
- (HombachC) updated dependencies

## 1.10.2 (2026-11-01)

- (HombachC) added a migration guide from the go-e adapter (ioBroker.go-e) in English and German
- (HombachC) fixed the RFID card energy (statistics.RFID<n>.chargedEnergy) on gen 3+ chargers freezing at the value read at adapter start: it is now read from the API V2 card keys in Wh precision, with an API V1 fallback refreshed every cycle (#889)

## 1.10.1 (2026-10-31)

- (HombachC) an unreachable charger (e.g. without power) is now shown offline: its info.connection turns false, live readings are cleared and it is left out of ChargeManager and current budget until it answers again; the error is logged once instead of every cycle
- (HombachC) added read-only state info.ipAddress with the configured IP address of each charger
- (HombachC) log messages now name a charger by its configured name (e.g. charger "WEST - Tesla" (192.168.11.181)) instead of its number; the number is only used when no name is configured
- (typhosj) ChargeManager: new state `Settings.PhaseMode` switches between fixed one-phase, fixed three-phase and automatic phase switching at runtime; the instance option now only makes the automatic mode available

## 1.10.0 (2026-10-29)

- (HombachC) improved log message for invalid wallbox responses (no longer suggests checking the IP)
- (HombachC) fixed maxAmpTotal config: default 16 A, max 64 A consistent between admin and code
- (HombachC) fixed outdated native defaults in io-package.json (e.g. subtractSelfConsumption undefined on new installs)
- (typhosj) with ChargeNOW and ChargeManager both off, the adapter no longer aborts a charge it did not start - a charge started from the go-e app, the button or after a charger restart used to be cut off in the next cycle, until the vehicle gave up
- (typhosj) ChargeNOW now switches itself off when the vehicle is unplugged, and with the option above when the vehicle stops drawing power; it used to hold the charge release until switched off by hand, so the next vehicle plugged in started charging at the full ChargeNOW current. While ChargeNOW waits for a vehicle, nothing is sent to the charger
- (typhosj) ChargeNOW and ChargeManager are now exclusive: switching one on switches the other off, instead of ChargeNOW silently taking precedence
- (typhosj) a ChargeManager that takes over a charger - at adapter start or after ChargeNOW - continues a running charge at its current, with a fresh shutdown delay; it used to start from its previous state and could withdraw the release in its first cycle
- (typhosj) ChargeManager: a charger in force state neutral, where it decides by itself and charges any vehicle, is now held off unless the adapter released it - firmware 60.6 comes back from every restart in that state, the go-e app sets it when a setting is saved, and firmware 59.4 and 60.6 set it when a vehicle is unplugged; the next vehicle used to charge at full power from the grid until the shutdown delay ran out. The release the charger reports in that state is no longer taken for one the adapter gave
- (HombachC) fixed TypeError in log when a state change arrives for an unconfigured wallbox number

## 1.9.0 (2026-10-28)

- (solar0x) new states `Wallbox_X.Power.VoltageL1`, `VoltageL2` and `VoltageL3` show the voltage the charger measures on each grid phase, in V; all hardware generations. As in the go-e app, a single-phase supply with L and N swapped shows its N voltage as L1
- (typhosj) new state `Wallbox_X.Power.GridFrequency` shows the grid frequency the charger measures, in Hz; hardware gen 3 and newer with HTTP API v2 enabled only, and it stays empty while the charger reports the frequency as unknown [#898]
- (typhosj) new state `Wallbox_X.info.chargeState` explains why the charger is charging or not - waiting for a vehicle, charging the home battery first, not enough PV surplus, ramping up to the start current, charging, current budget exhausted, both modes off; every change of the reason is also logged once. A charger that never started used to leave no trace in the log, because most of these reasons were only logged together with a write to the charger
- (typhosj) ChargeManager: new per-wallbox option to withdraw the charge release when the vehicle draws no power for 5 minutes - vehicles such as the Renault Zoe otherwise stay in charging mode, e.g. in the evening when the battery bonus keeps the release active (reported by a user)
- (HombachC) phase voltages and grid frequency are rounded to 2 decimal places
- (HombachC) updated dependencies

## 1.8.1 (2026-10-11)

- (typhosj) after an automatic switch from one to three phases the ChargeManager now continues at the power the car was charging with instead of the one-phase current; 16 A on one phase used to become 16 A on three phases (about 11 kW) and came down only one ampere per cycle, drawing the difference from the battery or the grid
- (typhosj) after an automatic switch from three to one phase the ChargeManager now also continues at the power reached so far, capped at what the surplus carries on one phase; it used to keep the three-phase current, so a car plugged in while the charger still held three phases from the last charge took about a minute longer to start

## 1.8.0 (2026-10-04)

- (HombachC) added an installation-wide total current budget (maximum total charging current) that caps the summed current of all wallboxes to protect a shared fuse, serving ChargeNOW before ChargeManager and keeping a wallbox without a connected vehicle off so idle wallboxes neither trip the fuse nor starve one that is already charging
- (HombachC) the total current budget now follows the measured charging current: a wallbox that draws less than allowed has its unused current reclaimed after a dwell and handed to the next wallbox, growing back one ampere per cycle when it uses what it gets - reductions are always applied before increases so the summed current never exceeds the fuse
- (HombachC) added concise debug logging for the ChargeManager control loops (surplus sharing, phase switching, total current budget)
- (HombachC) docs: documented the total current budget
- (typhosj) the phase mode (`psm`) is now only written when the charger reports a different mode instead of every cycle, because it is a stored charger setting
- (typhosj) ChargeManager: no charge release, charging current or phase switch is sent while no vehicle is plugged in, and an unchanged release or current is no longer re-sent every cycle - each write woke the charger's LEDs
- (typhosj) the charging current is no longer re-sent every cycle: the charger reports a written `amx` back as 0 and only shows the applied current in `amp`, so the check for an unchanged value never matched
- (typhosj) the charge release is no longer re-sent on every single cycle while the vehicle reports that it has finished charging - the charger confirms each write and keeps ignoring it, for up to 90 minutes in one logged case; it is still retried, just at a lower rate after the first five minutes
- (typhosj) ChargeManager: the charging current no longer follows a one-ampere change of its target, so a passing cloud no longer makes it step back and forth every cycle
- (typhosj) ChargeManager: a running charge now follows a falling surplus down to the minimum current - the 10 A start current also applied to a running charge, so currents between the minimum and 10 A were never written and the charger stayed at the 10 A written last, drawing the difference from the grid or the home battery until the surplus recovered or the shutdown delay ran out
- (HombachC) updated dependencies

## 1.7.0 (2026-09-18)

- (typhosj) admin: the wallbox list now explains that its order is the ChargeManager priority - the first entry receives the PV surplus first, later entries only the remainder
- (typhosj) ChargeManager: the PV surplus is now shared between all wallboxes instead of being offered to each one in full; wallboxes are served in configuration order, so the first entry has priority and later ones only receive the remaining surplus
- (typhosj) ChargeManager: a wallbox without a connected vehicle no longer reserves surplus and can no longer starve a wallbox that has a car waiting
- (HombachC) ChargeManager: optional automatic 1-/3-phase switching per wallbox (gen 3+, off by default) - switches up when one-phase charging saturates and back down when the surplus can no longer sustain three phases, with a dwell time to prevent flapping
- (HombachC) fixed: automatic phase switching no longer overwrites the manual `Settings.Charge3Phase` request - the automatic decision is now tracked internally, so the user's manual 1-/3-phase setting is preserved (and no longer persisted across restarts as if the user had set it)
- (HombachC) docs: clarified the multi-wallbox behaviour (list order = priority) and noted that no combined current limit across wallboxes is enforced yet
- (HombachC) updated axios
- (HombachC) switch to iobroker testing 6.x
- (HombachC) fixed repochecker warnings
- (HombachC) added node 26 tests

## 1.6.1 (2026-09-04)

- (typhosj) fixed: a wallbox whose effective maximum charging current is below 10 A - e.g. an 8 A coded cable or a per-wallbox maximum of 8 A - was rejected as invalid ChargeManager input and never charged from PV surplus. Such a wallbox now starts charging at its own maximum

## 1.6.0 (2026-08-29)

- (HombachC) added optional per-wallbox minimum and maximum charging current, applied to both ChargeManager and ChargeNOW and always kept within the installation-wide maximum
- (HombachC) the per-wallbox current limits now also respect the charger's reported hardware caps (absolute max, cable limit, minimum charging current), published as `info.hardwareMaxChargeCurrent` / `info.hardwareMinChargeCurrent`
- (typhosj) ChargeManager: added home-battery modes (disabled, minimum SoC, battery priority); installations without a home battery no longer need a constant helper state
- (typhosj) ChargeManager: added a battery SoC hysteresis and an optional maximum SoC age so surplus control stops on stale battery data
- (HombachC) admin: moved the maximum charging current to the standard settings tab and clarified that it is an installation-wide limit of the shared power supply, valid for all wallboxes and both charging modes

## 1.5.0 (2026-08-25)

- (HombachC) ChargeManager: grid reserve power and maximum battery bonus are now configurable (defaults 100 W / 2000 W) (#852)
- (HombachC) ChargeManager: minimum and maximum surplus charging current are now configurable, with the maximum raised to up to 32 A (#852)
- (HombachC) the configurable maximum charging current now caps ChargeNOW as well
- (HombachC) admin: moved the ChargeManager settings into their own configuration tab, separate from the standard settings

## 1.4.1 (2026-08-23)

- (typhosj) refactored the ChargeManager control decision into a deterministic, unit-tested function (#846); behavior unchanged
- (HombachC) fixed vulnerabilities

## 1.4.0 (2026-08-10)

- (HombachC) added info.unlockedByRFIDName with the name of the current session's RFID card, in parallel to unlockedByRFIDNo (#634)
- (HombachC) projectUtils: use extendObject instead of setObject in forceMode so user customizations survive restarts
- (HombachC) projectUtils: fixed min/max/step value of 0 being dropped from number state definitions

## 1.3.1 (2026-08-06)

- (HombachC) fixed "unlocked by RFID" always 0 on gen 3+ chargers: API V2 uses the "trx" key instead of "uby" (#634)
- (HombachC) live data is now refreshed every cycle in all modes, so read-only monitoring stays up to date
- (HombachC) API V2 not being reachable is now a single warning instead of an error (normal on hardware gen 1/2)
- (typhosj) use generic go-e brand logo as adapter icon (#843)

## 1.3.0 (2026-08-04)

- (HombachC) added info.accessControlState (go-e access_state: 0 = open, 1 = RFID/App required, 2 = price/automatic) (#634)
- (HombachC) tightened TypeScript types for go-e API response fields (removed any)

## 1.2.1 (2026-07-31)

- (typhosj) made ChargeManager surplus control more fail-safe: input validation, current clamped to 0-16 A, resilience of state-machine loop (#841)
- (HombachC) added support for firmware V60.5 (#800) and V60.6 (#844)
- (typhosj) added ChargeManager PV surplus configuration guide (#842)
- (HombachC) corrected no-battery helper-state recommendation for ChargeManager

## 1.2.0 (2026-07-12)

- (HombachC) added statisticsGlobal.chargePower state with the current total charging power of all chargers
- (HombachC) removed chai-based unit test dependencies; modernized test harness to Node.js assert (fixes Appveyor, #836)

## 1.1.0 (2026-07-05)

- (HombachC) fixed reading of "unlocked by RFID" (uby) on gen 3+ chargers via API V2
- (HombachC) read-only mode now suppresses all control commands (charge release, charging current, phase switching)
- (ioBroker-Bot) Adapter requires admin >= 7.8.23 now.

## 1.0.4 (2026-07-04)

- (HombachC) harmonized i18n files
- (HombachC) improved README and English texts
- (HombachC) reworked translations in all languages
- (HombachC) added 5s timeout to all HTTP requests to chargers
- (HombachC) fixed adapter stop when no charger is reachable at startup; warn per unreachable charger
- (HombachC) fixed German fallback text for RFID card channel names
- (HombachC) added upper bound validation for cycle time
- (HombachC) added link to manufacturer's website

## 1.0.3 (2026-07-03)

- (HombachC) added translations
- (HombachC) fixed state roles

## 1.0.2 (2026-07-01)

- (HombachC) fix RFID data readout for gen 3+ chargers via API V2 (#802)
- (HombachC) prepared for beta repo
- (HombachC) eliminate yarn
- (HombachC) upgraded adapter-core
- (HombachC) updated axios

## 1.0.1 (2026-05-17)

- (HombachC) fix total stats
- (HombachC) fix adapter checker findings
- (HombachC) fix docu
- (HombachC) fix tsconfig

## 1.0.0 (2026-05-17)

- (HombachC) BREAKING: switched to multi charger support (#801), (#807)
- (HombachC) BREAKING: adapter needs node 22 now
- (HombachC) adapter requires admin >=7.6.20 now
- (HombachC) updated typescript from 5.9.3 to 6.0.3
- (HombachC) added RFID info (name, id, consumption) (#802)

## 0.21.4 (2026-04-19)

- (HombachC) prepare multi-charger support
- (HombachC) update axios
- (HombachC) switch to ES2023 code
- (HombachC) fix vulnerabilities

## 0.21.3 (2026-01-01)

- (HombachC) added support for firmware V60.0
- (HombachC) added support for firmware V60.1
- (HombachC) added support for firmware V60.2
- (HombachC) year 2026 changes
- (HombachC) update axios
- (HombachC) update iobroker/testing (#759)

## 0.21.2 (2025-10-19)

- (HombachC) update NPM deployment system
- (HombachC) code optimizations

## 0.21.1 (2025-09-26)

- (HombachC) update adapter-core
- (HombachC) update adapter-dev (#742)
- (HombachC) update chai system (#729)
- (HombachC) fix vulnerability with axios

## 0.21.0 (2025-08-17)

- (HombachC) BREAKING: dropped node.js 18 support
- (HombachC) BREAKING: dropped js-controller 5 support
- (HombachC) add tests for node 24
- (HombachC) remove tests for node 18
- (HombachC) fix vulnerability

## 0.20.3 (2025-07-17)

- (HombachC) add state for unlocked by (#634)
- (HombachC) added support for firmware V59.4 (#716)

## 0.20.2 (2025-03-20)

- (HombachC) fix error in statechange recognition (#637)
- (HombachC) fix axios

## 0.20.1 (2025-03-05)

- (HombachC) bump dependencies

## 0.20.0 (2025-02-23)

- (HombachC) change to admin 7.4.10 as recommended by ioBroker

## 0.19.8 (2025-01-28)

- (HombachC) roll back bad ioBroker.testing
- (HombachC) added support for firmware V57.0 (#659)
- (HombachC) added support for firmware V57.1 (#660)

## 0.19.7 (2025-01-25)

- (HombachC) added support for firmware V56.11 (#658)

## 0.19.6 (2025-01-23)

- (HombachC) added support for firmware V56.9 (#657)
- (HombachC) ported adapter to TypeScript
- (HombachC) switch to ES2022
- (HombachC) fixed chai

## 0.19.5 (2025-01-01)

- (HombachC) harmonize tests, add tests for node 22
- (HombachC) fix bug in state subscription
- (HombachC) replace deprecated async state access
- (HombachC) year 2025 changes

## 0.19.4 (2024-08-14)

- (HombachC) fixed vulnerability in dependency

## 0.19.3 (2024-08-03)

- (HombachC) added support for firmware V56.8

## 0.19.2 (2024-08-03)

- (HombachC) added support for firmware V56.2

## 0.19.1 (2024-06-11)

- (HombachC) fixed known vulnerability in dependency

## 0.19.0 (2024-05-30)

- (HombachC) intruduced possibility to not subtract charger power from homeconsumption

## 0.18.1 (2024-05-28)

- (HombachC) change test procedure to ioBroker standard
- (HombachC) revert eslint to 8.57
- (HombachC) add info.connection state (#564)
- (HombachC) add node 21 tests
- (HombachC) handle not reachable chargers (#563)

## 0.18.0 (2024-04-19)

- (HombachC) BREAKING: dropped support for node.js 16 (#558)
- (HombachC) BREAKING: js-controller >= 5 is required (#559)
- (HombachC) updated adapter-core to 3.1.4

## 0.17.5 (2024-03-27)

- (HombachC) smaller logo
- (HombachC) corrected io-package.json according to new schema

## 0.17.4 (2024-03-27)

- (HombachC) added support for firmware V56.1

## 0.17.3 (2024-03-27)

- (HombachC) Update github workflows
- (HombachC) update adapter-core to 3.0.6

## 0.17.2 (2024-01-16)

- (HombachC) Fix error in calling API V2 on old HW

## 0.17.1 (2024-01-10)

- (HombachC) Fix phases calculation error (#533)

## 0.17.0 (2024-01-10)

- (HombachC) BREAKING: dropped support for js-controller 3.x
- (HombachC) Implement API V2 to get and switch charging phases
- (HombachC) optimized sentry logging

## 0.16.3 (2023-12-23)

- (HombachC) add support for V055.8
- (HombachC) year 2024 changes

## 0.16.2 (2023-11-19)

- (HombachC) add support for V055.5 & V055.7
- (HombachC) Change Sentry logging to new project

## 0.16.1 (2023-11-19)

- (HombachC) Add support for V054.11

## 0.16.0 (2023-11-18)

- (HombachC) replaced got by axios

## 0.15.5 (2023-11-18)

- (HombachC) Add support for V054.7, code cleanup

## 0.15.4 (2023-10-01)

- (HombachC) Several dependency updates, bump adapter-core to 3.x

## 0.15.3 (2023-06-29)

- (HombachC) acknowledge settings states after adoption

## 0.15.2 (2023-06-26)

- (HombachC) Changed config screen to ioBroker.admin 5 version

## 0.15.1 (2023-06-19)

- (HombachC) removed travis

## 0.15.0 (2023-06-15)

- (HombachC) BREAKING: dropped node.js 14 support
- (HombachC) Add tests for node.js 20, removed for node.js 14, bumped dependencies
- (HombachC) BREAKING: dropped ioBroker.admin 4 support

## 0.14.4 (2023-04-09)

- (HombachC) bumped dependencies

## 0.14.3 (2022-12-29)

- (HombachC) year 2023 changes

## 0.14.2 (2022-06-27)

- (HombachC) bumped dependencies because of security vulnerability

## 0.14.1 (2022-06-05)

- (HombachC) small code tweaks, removed gulp

## 0.14.0 (2022-05-08)

- (HombachC) BREAKING: dropped node.js 12 support
- (HombachC) Add tests for node.js 18, removed for node.js 12
- (HombachC) bumped dependencies to non node.js 12 support

## 0.13.0 (2022-05-06)

- (HombachC) introducing read-only mode

## 0.12.0 (2022-03-13)

- (HombachC) optimize system load

## 0.11.3 (2022-03-13)

- (HombachC) fix sentry error

## 0.11.2 (2022-01-28)

- (HombachC) small docu tweaks

## 0.11.1 (2022-01-02)

- (HombachC) year 2022 changes

## 0.11.0 (2021-12-17)

- (HombachC) dropped node.js 10 support, bumped dependencies

## 0.10.2 (2021-11-14)

- (HombachC) sentry finding: added unknown firmware 040; prior only 040.0 included

## 0.10.1 (2021-10-24)

- (HombachC) fixing error in adapter start-up
- (HombachC) changed error with unsupported firmware to warning - run adapter also with this firmwares

## 0.10.0 (2021-10-24)

- (HombachC) added sentry.io support

## 0.9.2 (2021-10-17)

- (HombachC) fixed error in charger state feedback

## 0.9.0 (2021-10-04)

- (HombachC) support for firmware 041.0

## 0.8.0 (2021-05-09)

- (HombachC) added gridphase correction to charge logic

## 0.7.5 (2021-05-09)

- (HombachC) added tests for node.js 16

## 0.7.0 (2021-04-11)

- (HombachC) added measured maximum current

## 0.6.0 (2021-03-15)

- (HombachC) fix error in foreign state popup

## 0.5.0 (2020-12-20)

- (HombachC) introduces selectable external states for charge control

## 0.4.0 (2020-12-11)

- (HombachC) added use of amx (non persistent set of charge current) to protect hardware (firmware 040 only)

## 0.3.3 (2020-12-08)

- (HombachC) added check of firmware version

## 0.3.2 (2020-12-08)

- (HombachC) added poll of firmware version, fixed error in CarStateString

## 0.2.0 (2020-09-11)

- (HombachC) changed type to vehicle

## 0.0.1 (2020-06-27)

- (HombachC) initial release
