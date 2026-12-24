"""Parts shared by the architecture figures: the language, groups of components, component cards, straight labels."""
import os

from infokit import F, dot_list, para, rw

LANG = os.environ.get("FIG_LANG", "en")   # "en" or "ko"


def tied(text):
    """A ~ stands for a space at which no line breaks."""
    return text.replace("~", chr(160))


def group(d, x, y, w, h, title, note=None, color="muted", size=17, shift=0):
    """A titled area that holds component cards. shift moves the title right, away from an arrow that enters the area."""
    d.rect(x, y, w, h, rx=14, fill="card", stroke="cardline", sw=1.2)
    box = (x, y, w, h)
    d.text(x + 16 + shift, y + 28, title, size, 700, color, box=box)
    if note:
        d.text(x + 16 + shift + rw(title, size, 700) + 12, y + 28, note, 13, 400, "muted", box=box)


def node(d, x, y, w, h, icons, name, facts, role=None, color="line2", size=14.5):
    """A component: its icons in a row, its name, what it is, and a few facts."""
    box = (x, y, w, h)
    d.rect(x, y, w, h, rx=10, fill="panel", stroke=color, sw=1.3)
    side, gap = 44, 10
    ix = x + 14
    for ref in icons:
        d.icon(ref, ix, y + 14, side)
        ix += side + gap
    yy = para(d, x + 14, y + 82, w - 28, name, 16, 20, 700, "text", box=box)
    if role:
        yy = para(d, x + 14, yy + 20, w - 28, role, 13, 18, 400, "muted", box=box)
    if facts:
        dot_list(d, x + 14, yy + 27, w - 28, [tied(f) for f in facts], size, 20, 8, "text2", box=box)


def wide(d, x, y, w, h, icon, name, facts, role=None, color="line2", size=14.5):
    """A component whose text stands to the right of its icon."""
    box = (x, y, w, h)
    d.rect(x, y, w, h, rx=10, fill="panel", stroke=color, sw=1.3)
    side = 44
    d.icon(icon, x + 14, y + 14, side)
    tx, tw = x + 14 + side + 14, w - side - 42
    d.text(tx, y + 32, name, 16, 700, "text", box=box)
    yy = y + 32
    if role:
        yy = para(d, tx, yy + 20, tw, role, 13, 18, 400, "muted", box=box)
    if facts:
        dot_list(d, tx, yy + 27, tw, [tied(f) for f in facts], size, 20, 8, "text2", box=box)


def label(d, x, y, text, color="muted", anchor="middle", size=13):
    d.text(x, y, text, F(size, 1), 700, color, anchor)
