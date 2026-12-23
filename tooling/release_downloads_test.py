"""Unit tests for the release downloads section (run: python3 tooling/release_downloads_test.py)."""

import unittest

from release_downloads import format_download_section, update_release_body


def asset(name: str) -> dict:
    return {
        "name": name,
        "browser_download_url": f"https://github.com/example/project/releases/download/b10/{name}",
    }


ASSETS = [
    asset("HaejeokRisuai_0.0.10_x64-setup.exe"),
    asset("RisuAI-Android-b10.apk.sha256"),
    asset("HaejeokRisuai_0.0.10_amd64.AppImage.sig"),
    asset("HaejeokRisuai_0.0.10_aarch64.dmg"),
    asset("HaejeokRisuai_0.0.10_amd64.AppImage"),
    asset("RisuAI-Android-b10.apk"),
    asset("RisuAI-Termux-b10.tar.gz"),
    asset("RisuAI-Termux-b10.tar.gz.sha256"),
    asset("HaejeokRisuai_0.0.10_amd64.deb"),
    asset("latest.json"),
]


class FormatDownloadSectionTest(unittest.TestCase):
    def test_groups_installable_release_assets_into_platform_download_links(self):
        section = format_download_section(ASSETS)

        self.assertRegex(section, r"macOS:\n- \[HaejeokRisuai_0\.0\.10_aarch64\.dmg\]")
        self.assertRegex(
            section,
            r"Linux:\n- \[HaejeokRisuai_0\.0\.10_amd64\.AppImage\].*\n- \[HaejeokRisuai_0\.0\.10_amd64\.deb\]",
        )
        self.assertRegex(section, r"Termux:\n- \[RisuAI-Termux-b10\.tar\.gz\]")
        self.assertRegex(section, r"Android:\n- \[RisuAI-Android-b10\.apk\]")
        self.assertRegex(section, r"Windows:\n- \[HaejeokRisuai_0\.0\.10_x64-setup\.exe\]")
        self.assertNotRegex(section, r"sha256|\.sig|latest\.json")

    def test_replaces_an_existing_generated_section_without_duplicating_it(self):
        initial = update_release_body("## b10\n\nChanges", ASSETS)
        updated = update_release_body(initial, ASSETS)

        self.assertEqual(updated, initial)
        self.assertRegex(updated, r"^## b10\n\n<!-- release-downloads:start -->")
        self.assertRegex(updated, r"<!-- release-downloads:end -->\n\nChanges\n$")
        self.assertEqual(updated.count("## Downloads"), 1)

    def test_replaces_stale_asset_url_tags_with_the_requested_build_tag(self):
        stale_assets = [
            {
                **item,
                "browser_download_url": item["browser_download_url"].replace(
                    "/b10/", "/untagged-generated/"
                ),
            }
            for item in ASSETS
        ]

        updated = update_release_body("## b11\n\nChanges", stale_assets, "b11")

        self.assertIn("/releases/download/b11/", updated)
        self.assertNotIn("untagged-generated", updated)

    def test_omits_platforms_without_uploaded_assets_instead_of_failing(self):
        section = format_download_section(
            [item for item in ASSETS if not item["name"].endswith(".dmg")]
        )

        self.assertNotIn("macOS:", section)
        self.assertRegex(section, r"Linux:\n- \[HaejeokRisuai_0\.0\.10_amd64\.AppImage\]")
        self.assertRegex(section, r"Android:\n- \[RisuAI-Android-b10\.apk\]")
        self.assertRegex(section, r"Windows:\n- \[HaejeokRisuai_0\.0\.10_x64-setup\.exe\]")

    def test_fails_when_no_installable_release_assets_exist(self):
        with self.assertRaisesRegex(
            ValueError, "No installable release download was found"
        ):
            format_download_section(
                [
                    asset("RisuAI-Android-b10.apk.sha256"),
                    asset("HaejeokRisuai_0.0.10_amd64.AppImage.sig"),
                    asset("latest.json"),
                ]
            )


if __name__ == "__main__":
    unittest.main()
