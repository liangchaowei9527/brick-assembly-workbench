"""Validate color columns and assemble deterministic, supported brick layers."""

from collections import Counter
from typing import Annotated, Literal, cast

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    TypeAdapter,
    field_validator,
)
from pydantic_core import PydanticCustomError

BOARD = 8
HEIGHT = 6
UPRIGHT_HEIGHT = 10
STEP_SIZE = 6
Color = Literal["R", "Y", "B", "G", "W", "K", "S", "N", "O", "L", "C"]
BrickType = Literal["baseplate", "1x1", "1x2", "2x2", "2x4"]
Rotation = Literal[0, 90]
Source = Literal["ai", "sample"]
Cell = tuple[int, int, int]
Column = Annotated[str, StringConstraints(pattern=rf"^[RYBGWKSNOLC]{{0,{HEIGHT}}}$")]
Row = Annotated[list[Column], Field(min_length=BOARD, max_length=BOARD)]
NonemptyName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=48)]


class Sketch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["ok"]
    name: NonemptyName
    columns: Annotated[list[Row], Field(min_length=BOARD, max_length=BOARD)]

    @field_validator("columns")
    @classmethod
    def require_bricks(cls, rows: list[list[str]]) -> list[list[str]]:
        if not any(column for row in rows for column in row):
            raise PydanticCustomError("empty_sketch", "empty sketch")
        return rows


class Unsupported(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["unsupported"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]


sketch_adapter: TypeAdapter[Sketch | Unsupported] = TypeAdapter(Sketch | Unsupported)


class Part(BaseModel):
    id: str
    type: BrickType
    color: Color
    x: int
    y: int
    z: int
    rotation: Rotation = 0


class Step(BaseModel):
    index: int
    partIds: list[str]


class BillRow(BaseModel):
    type: BrickType
    color: Color
    quantity: int


class Assembly(BaseModel):
    name: str
    source: Source
    parts: list[Part]
    steps: list[Step]
    billOfMaterials: list[BillRow]


DIMENSIONS = {
    ("baseplate", 0): (BOARD, BOARD),
    ("2x2", 0): (2, 2),
    ("2x4", 0): (4, 2),
    ("2x4", 90): (2, 4),
    ("1x2", 0): (2, 1),
    ("1x2", 90): (1, 2),
    ("1x1", 0): (1, 1),
}
PLACEMENTS: tuple[tuple[BrickType, Rotation], ...] = (("2x2", 0), ("1x2", 0), ("1x2", 90), ("1x1", 0))
INVENTORY_ORDER = ("baseplate", "1x1", "1x2", "2x2", "2x4")
ELEVATION_PARTS: tuple[tuple[int, BrickType, Rotation], ...] = ((4, "2x4", 0), (2, "2x2", 0), (1, "1x2", 90))


def cells_at(x: int, y: int, z: int, width: int, depth: int) -> set[Cell]:
    return {(x + dx, y, z + dz) for dz in range(depth) for dx in range(width)}


def footprint(part: Part) -> set[Cell]:
    return cells_at(part.x, part.y, part.z, *DIMENSIONS[part.type, part.rotation])


def validate_coverage(parts: list[Part], expected: dict[Cell, str], *, min_support: float = 1) -> None:
    if sum(part.type == "baseplate" for part in parts) != 1:
        raise ValueError("assembly must contain one baseplate")
    base, *bricks = parts
    if base.type != "baseplate" or (base.x, base.y, base.z) != (0, -1, 0):
        raise ValueError("invalid baseplate")
    supported = footprint(base)
    covered = {}
    for part in bricks:
        cells = footprint(part)
        if sum((x, y - 1, z) in supported for x, y, z in cells) < len(cells) * min_support:
            raise ValueError("unsupported brick")
        for cell in cells:
            if cell in covered or expected.get(cell) != part.color:
                raise ValueError("overlap, out-of-bounds cell, or wrong color")
            covered[cell] = part.color
            supported.add(cell)
    if covered != expected:
        raise ValueError("incomplete assembly")


def _assembly(name: str, source: Source, parts: list[Part]) -> Assembly:
    steps = [Step(index=0, partIds=[parts[0].id])]
    layers: dict[int, list[str]] = {}
    for part in parts[1:]:
        layers.setdefault(part.y, []).append(part.id)
    for layer_ids in layers.values():
        for offset in range(0, len(layer_ids), STEP_SIZE):
            steps.append(Step(index=len(steps), partIds=layer_ids[offset:offset + STEP_SIZE]))
    counts = Counter((part.type, part.color) for part in parts)
    bill = [BillRow(type=kind, color=color, quantity=counts[kind, color])
            for kind, color in sorted(counts, key=lambda key: (INVENTORY_ORDER.index(key[0]), key[1]))]
    return Assembly(name=name, source=source, parts=parts, steps=steps, billOfMaterials=bill)


def assemble(sketch: Sketch, source: Source = "ai") -> Assembly:
    expected = {
        (x, y, z): color
        for z, row in enumerate(sketch.columns)
        for x, column in enumerate(row)
        for y, color in enumerate(column)
    }
    remaining = expected.copy()
    parts = [Part(id="baseplate", type="baseplate", color="S", x=0, y=-1, z=0)]
    for y in range(max(map(len, (column for row in sketch.columns for column in row)))):
        for z in range(BOARD):
            for x in range(BOARD):
                color = remaining.get((x, y, z))
                if color is None:
                    continue
                for kind, rotation in PLACEMENTS:
                    cells = cells_at(x, y, z, *DIMENSIONS[kind, rotation])
                    if all(remaining.get(cell) == color for cell in cells):
                        # Pydantic validates the color alphabet in each sketch column.
                        part = Part(id=f"brick-{len(parts):03d}", type=kind, color=cast(Color, color),
                                    x=x, y=y, z=z, rotation=rotation)
                        parts.append(part)
                        for cell in cells:
                            del remaining[cell]
                        break
    validate_coverage(parts, expected)
    return _assembly(sketch.name, source, parts)


def _fit_elevation_layer(row: list[Color | None], supports: set[int]) -> list[tuple[int, int, BrickType, Rotation, Color]]:
    # Examine each possible span from right to left. Preserve the most visible cells,
    # then prefer fewer bricks, while giving each brick at least half-stud support.
    best: list[list[tuple[int, int, BrickType, Rotation, Color]]] = [[] for _ in range(BOARD + 1)]
    for x in range(BOARD - 1, -1, -1):
        color = row[x]
        choices = [best[x + 1]]
        if color is not None:
            for width, kind, rotation in ELEVATION_PARTS:
                columns = range(x, x + width)
                if (x + width <= BOARD and all(row[cell] == color for cell in columns)
                        and 2 * sum(cell in supports for cell in columns) >= width):
                    choices.append([(x, width, kind, rotation, color), *best[x + width]])
        best[x] = max(choices, key=lambda bricks: (sum(brick[1] for brick in bricks), -len(bricks)))
    return best[0]


def assemble_elevation(name: str, rows: list[list[Color | None]]) -> Assembly | None:
    parts = [Part(id="baseplate", type="baseplate", color="S", x=0, y=-1, z=0)]
    expected: dict[Cell, str] = {}
    supports = set(range(BOARD))
    for y, row in enumerate(reversed(rows)):
        layer = _fit_elevation_layer(row, supports)
        if not layer:
            return None
        supports = set()
        for x, width, kind, rotation, color in layer:
            part = Part(id=f"brick-{len(parts):03d}", type=kind, color=color, x=x, y=y, z=3, rotation=rotation)
            parts.append(part)
            expected.update((cell, color) for cell in footprint(part))
            supports.update(range(x, x + width))
    visible = sum(cell is not None for row in rows for cell in row)
    if len(expected) < 2 * visible * 0.84:
        return None
    validate_coverage(parts, expected, min_support=0.5)
    return _assembly(name, "ai", parts)
