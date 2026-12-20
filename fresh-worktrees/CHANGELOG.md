# Changelog

## Unreleased

### Changed

* Fast-forward the clean, checked-out local base branch before creating a branch-off worktree.
* Warn and skip the local branch update when the source checkout is dirty instead of blocking workspace creation.
* Show a workspace-header indicator when a worktree is behind the source branch's remote-tracking ref.

## [5.0.2](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v5.0.1...fresh-worktrees-v5.0.2) (2026-12-20)


### Bug Fixes

* **fresh-worktrees:** start the next sweep only after the last one finishes ([#846](https://github.com/omercnet/paseo-plugins/issues/846)) ([@hteo1337](https://github.com/hteo1337)) ([396a45c](https://github.com/omercnet/paseo-plugins/commit/396a45ca4abe450eee327294b4fb4f67c83c21ba))

## [5.0.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v5.0.0...fresh-worktrees-v5.0.1) (2026-12-20)


### Bug Fixes

* **deps:** support Paseo 0.22.1 ([#834](https://github.com/omercnet/paseo-plugins/issues/834)) ([5b5c4ec](https://github.com/omercnet/paseo-plugins/commit/5b5c4ecaf49841a5db554daeb524ff015cb5da37))

## [5.0.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v4.0.2...fresh-worktrees-v5.0.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **fresh-worktrees:** require Paseo 0.20 and add a Behind pill, a stale-worktree footer notice and a bounded fetch ([#769](https://github.com/omercnet/paseo-plugins/issues/769))

### Features

* **fresh-worktrees:** require Paseo 0.20 and add a Behind pill, a stale-worktree footer notice and a bounded fetch ([#769](https://github.com/omercnet/paseo-plugins/issues/769)) ([7ef0f20](https://github.com/omercnet/paseo-plugins/commit/7ef0f20273152f4e83603c455720407abd950846))


### Bug Fixes

* **fresh-worktrees:** bound workspace freshness concurrency and cache poll fetches ([#741](https://github.com/omercnet/paseo-plugins/issues/741)) ([@vecyang1](https://github.com/vecyang1)) ([13f9a9f](https://github.com/omercnet/paseo-plugins/commit/13f9a9fb8b5d67d36608a11a0411353d48d86469))

## [4.0.2](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v4.0.1...fresh-worktrees-v4.0.2) (2026-12-01)


### Bug Fixes

* **deps:** drop the upper bound from requirements.paseo ([#722](https://github.com/omercnet/paseo-plugins/issues/722)) ([cceaf7f](https://github.com/omercnet/paseo-plugins/commit/cceaf7f5e9ea6d5b43df2282d5371c227ca3e324))
* **deps:** require a minimum Paseo version capped below the next minor ([#715](https://github.com/omercnet/paseo-plugins/issues/715)) ([0e31015](https://github.com/omercnet/paseo-plugins/commit/0e310153025bfc6e7d616fe9a5c64d8845daf4e6))

## [4.0.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v4.0.0...fresh-worktrees-v4.0.1) (2026-11-30)


### Bug Fixes

* **deps:** support Paseo 0.18.1 ([#709](https://github.com/omercnet/paseo-plugins/issues/709)) ([6365fba](https://github.com/omercnet/paseo-plugins/commit/6365fba8dcc7a16ffaa74ec3fa2f042a5d8b02e1))

## [4.0.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.1.4...fresh-worktrees-v4.0.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **fresh-worktrees:** fresh-worktrees now requires Paseo ^0.13.0; Paseo 0.11 and 0.12 hosts can no longer load it.

### Features

* **fresh-worktrees:** import ScrollView from client/ui and require Paseo 0.13 or later ([#667](https://github.com/omercnet/paseo-plugins/issues/667)) ([3d32f36](https://github.com/omercnet/paseo-plugins/commit/3d32f36e57ead7b237d0da33bf186074ace33f2a))

## [3.1.4](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.1.3...fresh-worktrees-v3.1.4) (2026-11-20)


### Bug Fixes

* **deps:** support Paseo 0.17.0-beta.1 ([b099c0e](https://github.com/omercnet/paseo-plugins/commit/b099c0ef5e1268127e84e382b8452a83413d8952))

## [3.1.3](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.1.2...fresh-worktrees-v3.1.3) (2026-11-10)


### Bug Fixes

* **deps:** support Paseo 0.16 ([#574](https://github.com/omercnet/paseo-plugins/issues/574)) ([e53096c](https://github.com/omercnet/paseo-plugins/commit/e53096cea4c11ed81de3757c9f9710fa0042b723))

## [3.1.2](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.1.1...fresh-worktrees-v3.1.2) (2026-11-07)


### Bug Fixes

* **fresh-worktrees:** share a refresh only between callers with the same signal ([#547](https://github.com/omercnet/paseo-plugins/issues/547)) ([2c16a8f](https://github.com/omercnet/paseo-plugins/commit/2c16a8f5c6bc195a2ba3c52718b225151593b208))

## [3.1.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.1.0...fresh-worktrees-v3.1.1) (2026-11-02)


### Bug Fixes

* **deps:** support Paseo 0.15.0-beta.1 ([#479](https://github.com/omercnet/paseo-plugins/issues/479)) ([89f4559](https://github.com/omercnet/paseo-plugins/commit/89f45597a6f634c856def38ed6a5a76782083a8b))

## [3.1.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.0.3...fresh-worktrees-v3.1.0) (2026-10-28)


### Features

* add listing icon to plugin manifests ([#418](https://github.com/omercnet/paseo-plugins/issues/418)) ([2e7aadd](https://github.com/omercnet/paseo-plugins/commit/2e7aaddac381bb2a5c596f95b1f9b7b8aee89cb2))

## [3.0.3](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.0.2...fresh-worktrees-v3.0.3) (2026-10-27)


### Bug Fixes

* **deps:** support Paseo 0.14.0-beta.1 ([0f019e0](https://github.com/omercnet/paseo-plugins/commit/0f019e054992660f589c14894c4382d51325dc31))

## [3.0.2](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.0.1...fresh-worktrees-v3.0.2) (2026-10-24)


### Bug Fixes

* **plugins:** accept Paseo 0.13 in the plugin manifest range ([bdb9435](https://github.com/omercnet/paseo-plugins/commit/bdb943595515ab7f21a93c66cffeb6844bacdcdb))

## [3.0.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v3.0.0...fresh-worktrees-v3.0.1) (2026-10-20)


### Bug Fixes

* **plugins:** declare Paseo 0.12 compatibility ([7dbbe2a](https://github.com/omercnet/paseo-plugins/commit/7dbbe2a15aa7fb92ae846afa89a174cbed749f8e))

## [3.0.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v2.2.1...fresh-worktrees-v3.0.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* the affected plugins no longer load on Paseo 0.9 or 0.10. Screen and sidebar IDs, params and settings are unchanged.

### Features

* require Paseo 0.11 and drop legacy surface navigation ([#286](https://github.com/omercnet/paseo-plugins/issues/286)) ([a46fe9e](https://github.com/omercnet/paseo-plugins/commit/a46fe9ee910c2cc485043d53c67dacf49bab402b))

## [2.2.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v2.2.0...fresh-worktrees-v2.2.1) (2026-10-08)


### Bug Fixes

* **plugins:** ship OVERVIEW.md in published packages ([640f9a4](https://github.com/omercnet/paseo-plugins/commit/640f9a4d7bd6dbad226c4ee1ebaa199abfc62776))

## [2.2.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v2.1.0...fresh-worktrees-v2.2.0) (2026-10-03)


### Features

* **fresh-worktrees:** add sidebar footer with stale workspace count and refresh all ([#254](https://github.com/omercnet/paseo-plugins/issues/254)) ([ec6b461](https://github.com/omercnet/paseo-plugins/commit/ec6b46171f606105b7d8e09aec1ff07d3cef35a4))
* **plugins:** declare Paseo 0.11 compatibility ([#248](https://github.com/omercnet/paseo-plugins/issues/248)) ([f983a8b](https://github.com/omercnet/paseo-plugins/commit/f983a8bf2025f009c178c15183d6cfac0b2024dd))

## [2.1.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v2.0.1...fresh-worktrees-v2.1.0) (2026-10-01)


### Features

* **plugins:** support Paseo 0.10.1 ([#221](https://github.com/omercnet/paseo-plugins/issues/221)) ([9d71ea0](https://github.com/omercnet/paseo-plugins/commit/9d71ea09eaa9ed67429813ed3e2de2567c14c825))

## [2.0.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v2.0.0...fresh-worktrees-v2.0.1) (2026-09-28)


### Bug Fixes

* **plugins:** prepare for Paseo 0.10 beta ([#186](https://github.com/omercnet/paseo-plugins/issues/186)) ([0294fd0](https://github.com/omercnet/paseo-plugins/commit/0294fd0fd7ad5101e724d4196a49ac27783b5483))

## [2.0.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v1.2.1...fresh-worktrees-v2.0.0) (2026-09-25)


### ⚠ BREAKING CHANGES

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170))

### Features

* require Paseo ^0.9.0 for all plugins ([#170](https://github.com/omercnet/paseo-plugins/issues/170)) ([04acfca](https://github.com/omercnet/paseo-plugins/commit/04acfcabcf8140edbd3a98681a72cabef7bb74ba))

## [1.2.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v1.2.0...fresh-worktrees-v1.2.1) (2026-09-19)


### Bug Fixes

* **fresh-worktrees:** use host-owned workspace subscriptions ([#128](https://github.com/omercnet/paseo-plugins/issues/128)) ([ec8e64c](https://github.com/omercnet/paseo-plugins/commit/ec8e64cb96f2bf48cb68be06280c4d039a46cec7))

## [1.2.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v1.1.1...fresh-worktrees-v1.2.0) (2026-09-18)


### Features

* **release:** publish plugins to npm ([#80](https://github.com/omercnet/paseo-plugins/issues/80)) ([3c93048](https://github.com/omercnet/paseo-plugins/commit/3c93048cfefda97d8c2bc1631e3428fb64bdad09))


### Bug Fixes

* **fresh-worktrees:** prepare for Paseo 0.9 ([#84](https://github.com/omercnet/paseo-plugins/issues/84)) ([17e45c2](https://github.com/omercnet/paseo-plugins/commit/17e45c2b3687949340339bcc0146563be6e9c631))

## [1.1.1](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v1.1.0...fresh-worktrees-v1.1.1) (2026-09-13)


### Bug Fixes

* **fresh-worktrees:** prevent freshness RPC storms ([#28](https://github.com/omercnet/paseo-plugins/issues/28)) ([6244ebe](https://github.com/omercnet/paseo-plugins/commit/6244ebec4dee63694fa16a376877453510d9364f))

## [1.1.0](https://github.com/omercnet/paseo-plugins/compare/fresh-worktrees-v1.0.0...fresh-worktrees-v1.1.0) (2026-09-10)


### Features

* **fresh-worktrees:** keep local base branch current ([#9](https://github.com/omercnet/paseo-plugins/issues/9)) ([2ebd062](https://github.com/omercnet/paseo-plugins/commit/2ebd0620d4356103c2a162b503103090b7289add))

## 1.0.0 (2026-09-10)


### Bug Fixes

* upgrade plugins to Paseo 0.8.0 ([c6b4e40](https://github.com/omercnet/paseo-plugins/commit/c6b4e4081fc9527de0ca6183a3903ff5ec4f93c4))
* upgrade plugins to Paseo 0.8.0 ([d7ad454](https://github.com/omercnet/paseo-plugins/commit/d7ad4540d2e1875bdf4a4d21f76ded25cac2f3dc))
