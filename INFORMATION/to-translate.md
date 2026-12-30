# Translation status

English (`en-US`) is the source of truth with 1006 strings. Every other locale in
`napture/i18n.js` is compared against it, so a new language appears here as soon as it is
added.

## Coverage

| Language | Code | Translated | Completeness | Identical to English |
| --- | --- | --- | --- | --- |
| English (United States) | `en-US` | 1006/1006 | 100.0% | — |
| English (Canadian) | `en-CA` | 994/1006 | 98.8% | 846 |
| Cute Engwish | `cute` | 993/1006 | 98.7% | 123 |

## English (Canadian) — `en-CA`

12 strings are missing.

| Key | English | Used in |
| --- | --- | --- |
| `extension_zip_install_label` | Install from .zip file | `napture/settings-ui.js:426`<br>`napture/settings-ui.js:2336` |
| `extension_zip_install_desc` | Choose a .zip file of an unpacked extension. The manifest.json can be at the zip root or inside one top folder. Drop a .zip file onto this section to install it too. | `napture/settings-ui.js:427`<br>`napture/settings-ui.js:2337` |
| `extension_zip_install_btn` | Choose .zip file | `napture/settings-ui.js:428`<br>`napture/settings-ui.js:2341` |
| `extension_zip_installed_toast` | installed from .zip | `napture/settings-ui.js:429` |
| `ext_zip_wrong_type` | Choose a .zip file to install | `napture/extensions.js:819`<br>`napture/extensions.js:828`<br>`napture/extensions.js:856`<br>`napture/extensions.js:865` |
| `ext_zip_not_found` | The .zip file could not be found | `napture/extensions.js:825`<br>`napture/extensions.js:862` |
| `ext_zip_invalid` | The file is not a valid .zip archive | `napture/extensions.js:723`<br>`napture/extensions.js:834`<br>`napture/extensions.js:872` |
| `ext_zip_no_manifest` | The .zip file has no manifest.json at its root or in one top folder | `napture/extensions.js:839`<br>`napture/extensions.js:843`<br>`napture/extensions.js:877`<br>`napture/extensions.js:881` |
| `ext_zip_bad_manifest` | The .zip file has an invalid manifest.json (it needs manifest_version, name and version) | `napture/extensions.js:762`<br>`napture/extensions.js:765`<br>`napture/extensions.js:768`<br>`napture/extensions.js:771`<br>`napture/extensions.js:774`<br>`napture/extensions.js:778`<br>`napture/extensions.js:785`<br>`napture/extensions.js:933`<br>`napture/extensions.js:937`<br>`napture/extensions.js:944` |
| `ext_zip_unsafe_path` | The .zip file contains an unsafe path: {path} | `napture/extensions.js:699`<br>`napture/extensions.js:703`<br>`napture/extensions.js:707`<br>`napture/extensions.js:961` |
| `ext_zip_too_many_files` | The .zip file has too many files (maximum {max}) | `napture/extensions.js:732` |
| `ext_zip_too_large` | The unpacked .zip file is too large (maximum {maxMb} MB) | `napture/extensions.js:737`<br>`napture/extensions.js:965` |

## Cute Engwish — `cute`

13 strings are missing.

| Key | English | Used in |
| --- | --- | --- |
| `extension_zip_install_label` | Install from .zip file | `napture/settings-ui.js:426`<br>`napture/settings-ui.js:2336` |
| `extension_zip_install_desc` | Choose a .zip file of an unpacked extension. The manifest.json can be at the zip root or inside one top folder. Drop a .zip file onto this section to install it too. | `napture/settings-ui.js:427`<br>`napture/settings-ui.js:2337` |
| `extension_zip_install_btn` | Choose .zip file | `napture/settings-ui.js:428`<br>`napture/settings-ui.js:2341` |
| `extension_zip_installed_toast` | installed from .zip | `napture/settings-ui.js:429` |
| `updates_managed_by_flatpak` | Napture updates come from Flatpak. | `napture/settings-ui.js:3076` |
| `ext_zip_wrong_type` | Choose a .zip file to install | `napture/extensions.js:819`<br>`napture/extensions.js:828`<br>`napture/extensions.js:856`<br>`napture/extensions.js:865` |
| `ext_zip_not_found` | The .zip file could not be found | `napture/extensions.js:825`<br>`napture/extensions.js:862` |
| `ext_zip_invalid` | The file is not a valid .zip archive | `napture/extensions.js:723`<br>`napture/extensions.js:834`<br>`napture/extensions.js:872` |
| `ext_zip_no_manifest` | The .zip file has no manifest.json at its root or in one top folder | `napture/extensions.js:839`<br>`napture/extensions.js:843`<br>`napture/extensions.js:877`<br>`napture/extensions.js:881` |
| `ext_zip_bad_manifest` | The .zip file has an invalid manifest.json (it needs manifest_version, name and version) | `napture/extensions.js:762`<br>`napture/extensions.js:765`<br>`napture/extensions.js:768`<br>`napture/extensions.js:771`<br>`napture/extensions.js:774`<br>`napture/extensions.js:778`<br>`napture/extensions.js:785`<br>`napture/extensions.js:933`<br>`napture/extensions.js:937`<br>`napture/extensions.js:944` |
| `ext_zip_unsafe_path` | The .zip file contains an unsafe path: {path} | `napture/extensions.js:699`<br>`napture/extensions.js:703`<br>`napture/extensions.js:707`<br>`napture/extensions.js:961` |
| `ext_zip_too_many_files` | The .zip file has too many files (maximum {max}) | `napture/extensions.js:732` |
| `ext_zip_too_large` | The unpacked .zip file is too large (maximum {maxMb} MB) | `napture/extensions.js:737`<br>`napture/extensions.js:965` |
