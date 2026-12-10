"""Read the PDF downloaded by the browser without using the exporter."""

import json
import math
import sys

from pypdf import PdfReader


def inspect_pdf(path: str) -> list[dict]:
    result = []
    for page in PdfReader(path).pages:
        image_dpi = []
        rectangles = 0
        transform = (1.0, 0.0, 0.0, 1.0)
        stack = []
        resources = page["/Resources"].get("/XObject", {})
        images = resources.get_object() if resources else {}
        embedded_fonts = []
        fonts = page["/Resources"].get("/Font")
        if fonts:
            for ref in fonts.get_object().values():
                font = ref.get_object()
                faces = font.get("/DescendantFonts") or [font]
                for face in faces:
                    descriptor_ref = face.get_object().get("/FontDescriptor")
                    descriptor = descriptor_ref.get_object() if descriptor_ref else {}
                    if "/ToUnicode" in font and any(key in descriptor for key in (
                        "/FontFile", "/FontFile2", "/FontFile3",
                    )):
                        embedded_fonts.append(str(font.get("/BaseFont")))
        for operands, operator in page.get_contents().operations:
            if operator == b"q":
                stack.append(transform)
            elif operator == b"Q":
                transform = stack.pop()
            elif operator == b"cm":
                a, b, c, d, _, _ = map(float, operands)
                x, y, z, w = transform
                transform = (a * x + b * z, a * y + b * w, c * x + d * z, c * y + d * w)
            elif operator == b"re":
                rectangles += 1
            elif operator == b"Do":
                image = images[operands[0]].get_object()
                if image.get("/Subtype") == "/Image":
                    x, y, z, w = transform
                    image_dpi.append(round(min(
                        image["/Width"] * 72 / math.hypot(x, y),
                        image["/Height"] * 72 / math.hypot(z, w),
                    ), 1))
        result.append({
            "width": float(page.mediabox.width),
            "height": float(page.mediabox.height),
            "text": page.extract_text(),
            "imageDpi": image_dpi,
            "rectangles": rectangles,
            "embeddedUnicodeFonts": embedded_fonts,
        })
    return result


if __name__ == "__main__":
    print(json.dumps(inspect_pdf(sys.argv[1])))
