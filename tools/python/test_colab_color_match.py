import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from colab_color_match import color_match_project, KEYFRAMES_DIR, SYSTEM_DIR


class ColabColorMatchTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.archive = self.root / SYSTEM_DIR
        self.board = self.archive / "episodes/ep01/storyboard.json"
        self.board.parent.mkdir(parents=True)
        (self.archive / "project.json").write_text('{"id":"cafe"}', encoding="utf-8")
        (self.root / KEYFRAMES_DIR).mkdir()
        self.shots = []
        for shot, color in [("shot_01", (160, 100, 70, 235)), ("shot_02", (70, 100, 160, 200))]:
            path = f"{KEYFRAMES_DIR}/{shot}.png"
            Image.new("RGBA", (21, 18), color).save(self.root / path)
            self.shots.append({"id": shot, "activeKeyframeAId": "take", "keyframeACandidates": [{"id": "take", "path": path}]})
        self.save_board()

    def save_board(self):
        self.board.write_text(json.dumps({"episodeId": "ep01", "shots": self.shots}), encoding="utf-8")

    def test_real_pixels_receipts_and_repeat_run(self):
        before = {p: p.read_bytes() for p in (self.root / KEYFRAMES_DIR).glob("*.png")}
        receipts = color_match_project(self.root, "cafe", "ep01")
        for item in receipts:
            image_path = self.root / item["outputPath"]
            self.assertEqual(item, json.loads(Path(str(image_path) + ".stagecut.json").read_text(encoding="utf-8")))
            self.assertEqual(hashlib.sha256(image_path.read_bytes()).hexdigest(), item["sha256"])
            self.assertEqual(hashlib.sha256(before[self.root / item["sourcePath"]]).hexdigest(), item["sourceSha256"])
            self.assertEqual(self.root / KEYFRAMES_DIR / "colab", image_path.parent)
        with Image.open(self.root / receipts[0]["outputPath"]) as reference:
            self.assertEqual(reference.getpixel((0, 0)), (160, 100, 70, 235))
        with Image.open(self.root / receipts[1]["outputPath"]) as graded:
            r, g, b, a = graded.getpixel((0, 0))
            self.assertGreater(r, 70)
            self.assertLess(b, 160)
            self.assertEqual((a, graded.size), (200, (21, 18)))
        self.assertEqual(receipts, color_match_project(self.root, "cafe", "ep01"))
        self.assertTrue(all(p.read_bytes() == data for p, data in before.items()))

    def test_specific_frame_candidate_and_reference(self):
        for shot in self.shots:
            shot["keyframeBCandidates"] = [{"id": "tail", "path": shot["keyframeACandidates"][0]["path"]}]
        self.save_board()
        receipt, = color_match_project(self.root, "cafe", "ep01", ["shot_01"], "B", "shot_02", {"shot_01": "tail"})
        self.assertEqual((receipt["role"], receipt["shotId"], receipt["referenceShotId"]), ("keyframe_b", "shot_01", "shot_02"))
        with self.assertRaisesRegex(ValueError, "candidate"):
            color_match_project(self.root, "cafe", "ep01", ["shot_01"], "B", candidate_ids={"shot_01": "wrong"})

    def test_reject_wrong_project_shot_and_outside_asset(self):
        with self.assertRaisesRegex(ValueError, "project folder"):
            color_match_project(self.root, "wrong_project", "ep01")
        with self.assertRaisesRegex(ValueError, "Unknown shot"):
            color_match_project(self.root, "cafe", "ep01", ["shot_03"])
        self.shots[0]["keyframeACandidates"][0]["path"] = "../private.png"
        self.save_board()
        with self.assertRaisesRegex(ValueError, "project-relative"):
            color_match_project(self.root, "cafe", "ep01")


if __name__ == "__main__":
    unittest.main()
