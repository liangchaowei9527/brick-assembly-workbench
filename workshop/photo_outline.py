"""Find clear foreground silhouettes and sample them on a brick grid."""

from collections import Counter
from collections.abc import Iterator
from colorsys import rgb_to_hsv
from dataclasses import dataclass
from io import BytesIO
from statistics import median
from typing import Protocol, cast

from PIL import Image, ImageFilter

from .bricks import BOARD, UPRIGHT_HEIGHT, Color

MASK_EDGE = 128
RGB = tuple[int, int, int]
Point = tuple[int, int]


class RGBPixels(Protocol):
    def __getitem__(self, point: Point) -> RGB: ...


def _rgb_pixels(image: Image.Image) -> RGBPixels:
    # find_outline converts the input to RGB before sampling or building a mask.
    return cast(RGBPixels, image.load())


def _background(samples: list[RGB]) -> tuple[float, float, float]:
    return tuple(median(channel) for channel in zip(*samples))


def _components(points: set[Point]) -> list[set[Point]]:
    components = []
    while points:
        first = points.pop()
        component = {first}
        pending = [first]
        while pending:
            x, y = pending.pop()
            for neighbor in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if neighbor in points:
                    points.remove(neighbor)
                    component.add(neighbor)
                    pending.append(neighbor)
        components.append(component)
    return sorted(components, key=len, reverse=True)


def _brick_color(rgb: RGB) -> Color:
    hue, saturation, value = rgb_to_hsv(*(channel / 255 for channel in rgb))
    if saturation < 0.21:
        if value > 0.72:
            return "W"
        return "K" if value < 0.22 else "S"
    if hue < 0.055 or hue >= 0.92:
        return "R"
    if hue < 0.11:
        return "O" if value > 0.60 else "N"
    if hue < 0.16:
        return "Y" if value > 0.61 else "N"
    if hue < 0.28:
        return "L"
    if hue < 0.46:
        return "G"
    return "C" if hue < 0.56 and value > 0.60 else "B"


def _color_distance(first: tuple[float, ...], second: tuple[float, ...]) -> float:
    return max(abs(a - b) for a, b in zip(first, second))


def _border_palette(border: list[RGB]) -> list[RGB]:
    counts = Counter(cast(RGB, tuple(channel // 16 * 16 + 8 for channel in pixel)) for pixel in border)
    colors: list[RGB] = []
    for color, _ in counts.most_common():
        if all(_color_distance(color, chosen) > 31 for chosen in colors):
            colors.append(color)
        covered = sum(count for sample, count in counts.items()
                      if any(_color_distance(sample, chosen) <= 31 for chosen in colors))
        if covered >= 0.94 * len(border):
            return colors
        if len(colors) >= 3:
            break
    return []


def _foreground(image: Image.Image) -> set[Point]:
    width, height = image.size
    if min(width, height) < 8:
        return set()
    pixels = _rgb_pixels(image)
    border = [pixels[x, y] for x in range(width) for y in (0, height - 1)]
    border.extend(pixels[x, y] for y in range(height) for x in (0, width - 1))
    background = _background(border)
    similar = sum(_color_distance(pixel, background) <= 25 for pixel in border)
    neutral = max(background) - min(background) <= 18 and similar >= 0.9 * len(border)
    edge_colors = [] if neutral else _border_palette(border)
    if not neutral and not edge_colors:
        return set()

    mask = Image.new("L", image.size)
    flags = mask.load()
    assert flags is not None
    for y in range(height):
        row_background = _background([pixels[x, y] for x in (0, 1, width - 2, width - 1)])
        brightness = sum(row_background) / 3
        chroma = max(row_background) - min(row_background)
        for x in range(width):
            rgb = pixels[x, y]
            # On neutral backgrounds, suppress soft shadows. For two-tone or colored
            # backgrounds, rule out pixels close to any prominent border color.
            if (neutral and (max(rgb) - min(rgb) >= chroma + 13 or abs(sum(rgb) / 3 - brightness) >= 64)
                    or not neutral and all(_color_distance(rgb, color) >= 38 for color in edge_colors)):
                flags[x, y] = 255

    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(3))
    flags = mask.load()
    assert flags is not None
    components = _components({(x, y) for y in range(height) for x in range(width) if flags[x, y]})
    if not components:
        return set()
    body = components[0]
    if not 0.018 * width * height <= len(body) <= 0.65 * width * height:
        return set()
    if len(components) > 1 and len(components[1]) >= 0.5 * len(body):
        return set()
    if any(x in (0, width - 1) or y in (0, height - 1) for x, y in body):
        return set()
    return body


@dataclass(frozen=True)
class PhotoOutline:
    image: Image.Image
    body: set[Point]
    left: int
    top: int
    width: int
    height: int


def find_outline(jpeg: bytes) -> PhotoOutline | None:
    with Image.open(BytesIO(jpeg)) as source:
        image = source.convert("RGB")
    image.thumbnail((MASK_EDGE, MASK_EDGE), Image.Resampling.LANCZOS)
    image = image.filter(ImageFilter.MedianFilter(3))
    body = _foreground(image)
    if not body:
        return None

    left, top = min(x for x, _ in body), min(y for _, y in body)
    return PhotoOutline(image, body, left, top, max(x for x, _ in body) - left + 1,
                        max(y for _, y in body) - top + 1)


def _sample(outline: PhotoOutline, max_rows: int, *, cell_height: float = 1,
            min_coverage: float = 0.34) -> list[list[Color | None]]:
    image, body, left, top, width, height = (outline.image, outline.body, outline.left, outline.top,
                                             outline.width, outline.height)
    scale = min(BOARD / width, max_rows * cell_height / height)
    columns = max(1, round(width * scale))
    rows = max(1, round(height * scale / cell_height))
    offset_x = (BOARD - columns) // 2
    grid: list[list[Color | None]] = [[None] * BOARD for _ in range(rows)]
    pixels = _rgb_pixels(image)
    for row in range(rows):
        start_y = top + row * height // rows
        end_y = top + (row + 1) * height // rows
        for column in range(columns):
            start_x = left + column * width // columns
            end_x = left + (column + 1) * width // columns
            colors = Counter(_brick_color(pixels[x, y]) for y in range(start_y, end_y)
                             for x in range(start_x, end_x) if (x, y) in body)
            area = (end_x - start_x) * (end_y - start_y)
            if colors and sum(colors.values()) >= min_coverage * area:
                grid[row][offset_x + column] = colors.most_common(1)[0][0]
    while grid and not any(grid[0]):
        grid.pop(0)
    while grid and not any(grid[-1]):
        grid.pop()
    return grid


def upright_outlines(outline: PhotoOutline, *, requested: bool) -> Iterator[list[list[Color | None]]]:
    if not requested and outline.height < 1.18 * outline.width:
        return
    # A standard brick is 1.2 stud pitches tall. Use that proportion when
    # sampling the front face first. A square sample can preserve thin connections
    # that straddle the first grid's row boundaries.
    for ratio, coverage in ((1.2, 0.44), (1, 0.34)):
        rows = _sample(outline, UPRIGHT_HEIGHT, cell_height=ratio, min_coverage=coverage)
        if len(rows) > 1:
            yield rows


def flat_outline(outline: PhotoOutline) -> list[list[str]] | None:
    rows = _sample(outline, BOARD)
    if not rows:
        return None
    offset_z = (BOARD - len(rows)) // 2
    grid = [[""] * BOARD for _ in range(BOARD)]
    for index, row in enumerate(rows):
        # z=0 is the front of the baseplate. Put the top of the image toward the back.
        grid[BOARD - 1 - offset_z - index] = [color or "" for color in row]
    return grid
