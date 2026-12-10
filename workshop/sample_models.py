"""Original column sketches for the packaged samples."""

import json
from pathlib import Path

from .bricks import BOARD, Sketch, assemble

SAMPLES = (
    ("小屋", {
        # Front door and blue windows are solid color inlays.
        (1, 2): "WWWR", (2, 2): "WBRRR", (3, 2): "NNKWRR", (4, 2): "WBRRR", (5, 2): "WWWR",
        **{(x, z): "WWWR" + "R" * min(x - 1, 5 - x)
           for z in range(3, 7) for x in (1, 2, 3, 4, 5)},
        (5, 3): "WBWR", (5, 4): "WBWR", (5, 5): "WWWRWW",
        (1, 1): "GG", (5, 1): "GG", (2, 1): "G", (4, 1): "G", (3, 1): "S", (3, 0): "S",
    }),
    ("小鸭", {
        (3, 1): "NYYR", (4, 1): "NYYR", (2, 2): "YYYK", (5, 2): "YYYK",
        (3, 2): "YYYYYY", (4, 2): "YYYYYY", (3, 3): "YYYYYY", (4, 3): "YYYYYY",
        **{(x, z): "YYY" for x in range(2, 6) for z in range(4, 6)},
        (2, 3): "YY", (5, 3): "YY", (1, 4): "YY", (6, 4): "YY",
        (3, 6): "YY", (4, 6): "YY",
    }),
    ("机器人", {
        **{(x, z): "BWSWBW" for z in (4, 5) for x in range(2, 7)},
        (2, 4): "BWSWBW", (3, 4): "BWSWKW", (4, 4): "SWRWBW", (5, 4): "BWSWKW",
        (6, 4): "BWSWBW", (1, 4): "SBB", (7, 4): "SBB",
        (2, 2): "BB", (3, 2): "BB", (5, 2): "BB", (6, 2): "BB",
        (2, 3): "BW", (3, 3): "BWW", (5, 3): "BWW", (6, 3): "BW",
    }),
)


def generate_samples():
    for name, columns in SAMPLES:
        grid = [[""] * BOARD for _ in range(BOARD)]
        for (x, z), column in columns.items():
            grid[z][x] = column
        yield assemble(Sketch(status="ok", name=name, columns=grid), source="sample")


if __name__ == "__main__":
    target = Path(__file__).resolve().parents[1] / "src" / "samples.json"
    target.parent.mkdir(exist_ok=True)
    data = json.dumps([model.model_dump() for model in generate_samples()],
                      ensure_ascii=False, separators=(",", ":"))
    target.write_text(data + "\n", encoding="utf-8")
