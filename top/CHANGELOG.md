# Changelog

## [3.1.0](https://github.com/omercnet/paseo-plugins/compare/top-v3.0.1...top-v3.1.0) (2026-12-26)


### Features

* **top:** show every connected host side by side ([#882](https://github.com/omercnet/paseo-plugins/issues/882)) ([@stevenvo780](https://github.com/stevenvo780)) ([7685452](https://github.com/omercnet/paseo-plugins/commit/7685452e5b849fc0c9d93905d8ed89a8fedbd156))

## [3.0.1](https://github.com/omercnet/paseo-plugins/compare/top-v3.0.0...top-v3.0.1) (2026-12-22)


### Bug Fixes

* **top:** list archived agents every ten minutes, not on every refresh ([#845](https://github.com/omercnet/paseo-plugins/issues/845)) ([@hteo1337](https://github.com/hteo1337)) ([0761d5d](https://github.com/omercnet/paseo-plugins/commit/0761d5d04bcc0bea7f270dd7e4d50907dc35349e))

## [3.0.0](https://github.com/omercnet/paseo-plugins/compare/top-v2.0.2...top-v3.0.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* **top:** add heavy-session notifications, settings and chat footer ([#773](https://github.com/omercnet/paseo-plugins/issues/773))

### Features

* **top:** add heavy-session notifications, settings and chat footer ([#773](https://github.com/omercnet/paseo-plugins/issues/773)) ([0f342ed](https://github.com/omercnet/paseo-plugins/commit/0f342edda36676b06f04a695960cc2ee9842dfe2))

## [2.0.2](https://github.com/omercnet/paseo-plugins/compare/top-v2.0.1...top-v2.0.2) (2026-12-01)


### Bug Fixes

* **deps:** drop the upper bound from requirements.paseo ([#722](https://github.com/omercnet/paseo-plugins/issues/722)) ([cceaf7f](https://github.com/omercnet/paseo-plugins/commit/cceaf7f5e9ea6d5b43df2282d5371c227ca3e324))
* **deps:** require a minimum Paseo version capped below the next minor ([#715](https://github.com/omercnet/paseo-plugins/issues/715)) ([0e31015](https://github.com/omercnet/paseo-plugins/commit/0e310153025bfc6e7d616fe9a5c64d8845daf4e6))

## [2.0.1](https://github.com/omercnet/paseo-plugins/compare/top-v2.0.0...top-v2.0.1) (2026-11-30)


### Bug Fixes

* **deps:** support Paseo 0.18.1 ([#709](https://github.com/omercnet/paseo-plugins/issues/709)) ([6365fba](https://github.com/omercnet/paseo-plugins/commit/6365fba8dcc7a16ffaa74ec3fa2f042a5d8b02e1))

## [2.0.0](https://github.com/omercnet/paseo-plugins/compare/top-v1.1.3...top-v2.0.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **top:** top now requires Paseo ^0.13.0; Paseo 0.11 and 0.12 hosts can no longer load it.

### Features

* **top:** import Icon from client/ui and require Paseo 0.13 or later ([#664](https://github.com/omercnet/paseo-plugins/issues/664)) ([6675c56](https://github.com/omercnet/paseo-plugins/commit/6675c5673aab32f04d5ac9071c743b204861e282))

## [1.1.3](https://github.com/omercnet/paseo-plugins/compare/top-v1.1.2...top-v1.1.3) (2026-11-20)


### Bug Fixes

* **deps:** support Paseo 0.17.0-beta.1 ([b099c0e](https://github.com/omercnet/paseo-plugins/commit/b099c0ef5e1268127e84e382b8452a83413d8952))

## [1.1.2](https://github.com/omercnet/paseo-plugins/compare/top-v1.1.1...top-v1.1.2) (2026-11-10)


### Bug Fixes

* **deps:** support Paseo 0.16 ([#574](https://github.com/omercnet/paseo-plugins/issues/574)) ([e53096c](https://github.com/omercnet/paseo-plugins/commit/e53096cea4c11ed81de3757c9f9710fa0042b723))

## [1.1.1](https://github.com/omercnet/paseo-plugins/compare/top-v1.1.0...top-v1.1.1) (2026-11-02)


### Bug Fixes

* **deps:** support Paseo 0.15.0-beta.1 ([#479](https://github.com/omercnet/paseo-plugins/issues/479)) ([89f4559](https://github.com/omercnet/paseo-plugins/commit/89f45597a6f634c856def38ed6a5a76782083a8b))

## [1.1.0](https://github.com/omercnet/paseo-plugins/compare/top-v1.0.2...top-v1.1.0) (2026-10-28)


### Features

* add listing icon to plugin manifests ([#418](https://github.com/omercnet/paseo-plugins/issues/418)) ([2e7aadd](https://github.com/omercnet/paseo-plugins/commit/2e7aaddac381bb2a5c596f95b1f9b7b8aee89cb2))

## [1.0.2](https://github.com/omercnet/paseo-plugins/compare/top-v1.0.1...top-v1.0.2) (2026-10-27)


### Bug Fixes

* **deps:** support Paseo 0.14.0-beta.1 ([0f019e0](https://github.com/omercnet/paseo-plugins/commit/0f019e054992660f589c14894c4382d51325dc31))

## [1.0.1](https://github.com/omercnet/paseo-plugins/compare/top-v1.0.0...top-v1.0.1) (2026-10-24)


### Bug Fixes

* **plugins:** accept Paseo 0.13 in the plugin manifest range ([bdb9435](https://github.com/omercnet/paseo-plugins/commit/bdb943595515ab7f21a93c66cffeb6844bacdcdb))

## [1.0.0](https://github.com/omercnet/paseo-plugins/compare/top-v0.1.0...top-v1.0.0) (2026-10-19)


### ⚠ BREAKING CHANGES

* **top:** requires Paseo ^0.12.0. The includeBackground option throws on older hosts.

### Bug Fixes

* **top:** attribute agents in background workspaces ([#345](https://github.com/omercnet/paseo-plugins/issues/345)) ([fee66d6](https://github.com/omercnet/paseo-plugins/commit/fee66d64cf46cd3a07351d9308ff017e9d62d38b))
* **top:** derive PaseoApi type from plugin SDK so npm installs build ([#358](https://github.com/omercnet/paseo-plugins/issues/358)) ([477b85d](https://github.com/omercnet/paseo-plugins/commit/477b85d478d1e1fdc7a26795ae121b0312ee6462))

## [0.1.0](https://github.com/omercnet/paseo-plugins/compare/top-v0.0.1-alpha...top-v0.1.0) (2026-10-13)


### Features

* **top:** add host resource monitor plugin ([#324](https://github.com/omercnet/paseo-plugins/issues/324)) ([c9cfba4](https://github.com/omercnet/paseo-plugins/commit/c9cfba45a207ebec3f11ba212db6428e235a8ed9))
* **top:** list per-session load on macOS and Windows ([#330](https://github.com/omercnet/paseo-plugins/issues/330)) ([504b590](https://github.com/omercnet/paseo-plugins/commit/504b5907a3b44d72c0a15757a9a9f6e7ca03dd29))
