import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[1]
HEAD = "a" * 40
OTHER_HEAD = "b" * 40
CHECK = "Check the API release contract"


def check_run(conclusion="success", *, head=HEAD, name=CHECK, app="github-actions", number=1):
    return {
        "id": number,
        "head_sha": head,
        "name": name,
        "app": {"slug": app},
        "status": "completed" if conclusion else "in_progress",
        "conclusion": conclusion,
    }


def command_env(directory, **values):
    return {
        **os.environ,
        "GITHUB_OUTPUT": str(directory / "output"),
        **values,
    }


class ReleaseComponentsTest(unittest.TestCase):
    def run_release(self, paths, **outputs):
        if paths is not None:
            outputs["paths_released"] = json.dumps(paths)
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            output = directory / "output"
            result = subprocess.run(
                ["bash", REPO / "release/components.sh"],
                env=command_env(directory, RELEASE_OUTPUTS=json.dumps(outputs)),
                capture_output=True,
                text=True,
                timeout=5,
            )
            if result.returncode:
                self.assertFalse(output.exists())
                return result.stderr
            return json.loads(output.read_text().removeprefix("components="))

    def test_component_combinations(self):
        components = {
            ".": {"tag_name": "v2.0.0", "sha": HEAD},
            "api": {"tag_name": "api-v1.0.0", "sha": OTHER_HEAD},
        }
        for paths in ([], ["."], ["api"], [".", "api"]):
            with self.subTest(paths=paths):
                outputs = {
                    ("" if path == "." else f"{path}--") + key: value
                    for path in paths
                    for key, value in components[path].items()
                }
                self.assertEqual(self.run_release(paths, **outputs), {
                    path: components[path] for path in paths
                })

    def test_missing_tag_or_sha_fails(self):
        for outputs in (
            {"api--tag_name": "api-v1.0.0"},
            {"api--sha": HEAD},
            {"api--tag_name": "api-v1.0.0", "api--sha": "bad-sha"},
        ):
            with self.subTest(outputs=outputs):
                self.assertIn("Missing or invalid release metadata", self.run_release(["api"], **outputs))

    def test_missing_path_list_fails(self):
        self.assertIn("Invalid Release Please paths_released", self.run_release(None))


class RequiredChecksTest(unittest.TestCase):
    def run_merge(self, responses, *, required=None, timeout="30", merged=True):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / "gh").symlink_to(REPO / "tests/stub-gh")
            sleep = directory / "sleep"
            sleep.write_text("#!/bin/bash\nexit 0\n")
            sleep.chmod(0o755)
            (directory / "responses").write_text(json.dumps(responses))
            result = subprocess.run(
                ["bash", REPO / "merge-release/merge.sh"],
                env=command_env(
                    directory,
                    PATH=f"{directory}:{os.environ['PATH']}",
                    STUB_DIR=str(directory),
                    STUB_MERGED=json.dumps(merged),
                    GH_REPO="example/project",
                    CHECKS_TOKEN="checks",
                    MERGE_TOKEN="merge",
                    PULL_REQUEST="7",
                    MERGE_METHOD="squash",
                    START_TIMEOUT="0",
                    REQUIRED_CHECKS_TIMEOUT=timeout,
                    REQUIRED_CHECKS_JSON=json.dumps([CHECK] if required is None else required),
                ),
                capture_output=True,
                text=True,
                timeout=10,
            )
            log = directory / "calls"
            calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
            return result, calls

    def assert_no_merge(self, calls):
        self.assertFalse(any(call[1:3] == ["pr", "merge"] or call[-1] == "merge_method=squash" for call in calls))

    def test_waits_for_expected_check_then_merges_exact_head(self):
        result, calls = self.run_merge({
            "heads": [HEAD],
            "checks": [
                [[check_run(name="CI")]],
                [[check_run(None)]],
                [[], [check_run()]],
                [[check_run()]],
            ],
        })
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sum("/check-runs?" in " ".join(call) for call in calls), 4)
        self.assertTrue(all(f"/commits/{HEAD}/" in " ".join(call) for call in calls if "/check-runs?" in " ".join(call)))
        self.assertTrue(any(call[1:3] == ["pr", "checks"] and "--watch" in call for call in calls))
        self.assertEqual(calls[-1], [
            "merge", "api", "--method", "PUT", "repos/example/project/pulls/7/merge",
            "-f", f"sha={HEAD}", "-f", "merge_method=squash",
        ])

    def test_missing_wrong_head_and_wrong_app_do_not_satisfy_gate(self):
        for runs in ([], [check_run(head=OTHER_HEAD)], [check_run(app="unrelated-app")]):
            with self.subTest(runs=runs):
                result, calls = self.run_merge({"heads": [HEAD], "checks": [[runs]]}, timeout="0")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Timed out", result.stderr)
                self.assert_no_merge(calls)

    def test_requires_success(self):
        for verdict in ("failure", "cancelled", "skipped", "neutral"):
            with self.subTest(verdict=verdict):
                result, calls = self.run_merge({"heads": [HEAD], "checks": [[[check_run(verdict)]]]}, timeout="0")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Required release checks failed", result.stderr)
                self.assertIn(verdict, result.stderr)
                self.assert_no_merge(calls)

    def test_newer_attempt_supersedes_earlier_success_even_after_normal_gate(self):
        result, calls = self.run_merge({
            "heads": [HEAD],
            "checks": [
                [[check_run()]],
                [[check_run(None, number=2), check_run()]],
                [[check_run("failure", number=2), check_run()]],
            ],
        })
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("failure", result.stderr)
        self.assert_no_merge(calls)

    def test_head_moved_while_waiting(self):
        result, calls = self.run_merge({
            "heads": [HEAD, HEAD, OTHER_HEAD],
            "checks": [[[]], [[check_run()]]],
        })
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("head changed", result.stderr)
        self.assert_no_merge(calls)

    def test_multiple_named_checks(self):
        result, calls = self.run_merge({
            "heads": [HEAD],
            "checks": [[[check_run(), check_run("skipped", name="Another check")]]],
        }, required=[CHECK, "Another check"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Another check", result.stderr)
        self.assert_no_merge(calls)

    def test_protected_merge_refusal_has_no_fallback(self):
        result, calls = self.run_merge({
            "heads": [HEAD],
            "checks": [[[check_run()]]],
            "http_failure": True,
        })
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("protected branch", result.stderr)
        attempts = [call for call in calls if call[-1] == "merge_method=squash" or call[1:3] == ["pr", "merge"]]
        self.assertEqual(len(attempts), 1)

    def test_api_response_must_confirm_the_merge(self):
        result, _ = self.run_merge({"heads": [HEAD], "checks": [[[check_run()]]]}, merged=False)
        self.assertNotEqual(result.returncode, 0)

    def test_normal_checks_still_block_merge(self):
        result, calls = self.run_merge({
            "heads": [HEAD],
            "checks": [[[check_run()]]],
            "normal_failure": True,
        })
        self.assertNotEqual(result.returncode, 0)
        self.assert_no_merge(calls)

    def test_no_opt_in_preserves_legacy_merge(self):
        result, calls = self.run_merge({"heads": [HEAD]}, required=[])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls[-1], [
            "merge", "pr", "merge", "7", "--squash", "--admin", "--match-head-commit", HEAD,
        ])


if __name__ == "__main__":
    unittest.main()
