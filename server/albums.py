"""图库：「图库」文件夹（个人版在项目里，同事版在「文稿/WhatsApp 图库」），每个子文件夹是一个图库。

可以在 WhatsApp 插件里新建、改名、添加图片，也可以直接在访达里往文件夹里放图片。
删除的图库和图片移到「图库回收站」，不会直接抹掉。
"""
import io
import os
import re
import shutil
import sys
import subprocess
import time
import unicodedata
from pathlib import Path

if __package__:
    from . import edition
else:
    import edition

try:  # 没有 sips 的电脑（Windows）用 Pillow 做缩略图和 HEIC 转换；Mac 照旧用系统自带的 sips
    from PIL import Image, ImageOps
except ImportError:
    Image = ImageOps = None
HEIF = False
if Image is not None:
    try:  # 苹果手机的 HEIC 照片
        from pillow_heif import register_heif_opener
        register_heif_opener()
        HEIF = True
    except ImportError:
        pass

ROOT = edition.GALLERY
BIN = edition.GALLERY_BIN
SIPS = Path("/usr/bin/sips")  # 只有 Mac 有
WIN = sys.platform == "win32"
CACHE = ".v2t"
EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}
MIME = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}
MAX_IMAGE = 20 * 1024 * 1024
# Windows 的文件名还不能有 * ? " < > |，也不能叫 CON、NUL 之类
BAD = re.compile(r'[/\\:*?"<>|\x00-\x1f]' if WIN else r'[/\\:\x00-\x1f]')
RESERVED = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", re.I)


class AlbumError(Exception):
    pass


def _nfc(value):
    return unicodedata.normalize("NFC", value)


def _clean(value, limit, what):
    if not isinstance(value, str):
        raise AlbumError(what + "无效。")
    name = _nfc(value).strip()
    if not name or len(name) > limit or name.startswith(".") or BAD.search(name) or (
            WIN and (name.endswith(".") or RESERVED.match(name))):
        symbols = '/ \\ : * ? " < > |' if WIN else "/ \\ :"
        raise AlbumError(what + "不能为空，不超过 %d 个字，也不能含有 %s 这些符号。" % (limit, symbols))
    return name


def _find(folder, name, kind):
    """访达建的中文名可能是另一种 Unicode 写法，按规范化后的名字比对。"""
    want = _nfc(name)
    for entry in folder.iterdir() if folder.is_dir() else []:
        if _nfc(entry.name) == want and (entry.is_dir() if kind == "dir" else entry.is_file()):
            return entry
    return None


def _album(name):
    path = _find(ROOT, _clean(name, 40, "图库名称"), "dir")
    if not path:
        raise AlbumError("找不到这个图库，可能已改名或删除。请刷新图库。")
    return path


def _image(album, file):
    name = _clean(file, 200, "文件名")
    path = _find(_album(album), name, "file")
    if not path or path.suffix.lower() not in EXTS:
        raise AlbumError("找不到这张图片，可能已删除。请刷新图库。")
    return path


def _created(path):
    stat = path.stat()
    born = getattr(stat, "st_birthtime", None)
    if born:
        return born
    return stat.st_ctime if WIN else stat.st_mtime  # Windows 的 ctime 就是创建时间


def listing():
    ROOT.mkdir(parents=True, exist_ok=True)
    albums = []
    for entry in sorted((p for p in ROOT.iterdir() if p.is_dir() and not p.name.startswith(".")), key=_created):
        images = []
        for f in sorted(entry.iterdir(), key=lambda p: _nfc(p.name)):
            if f.is_file() and not f.name.startswith(".") and f.suffix.lower() in EXTS:
                stat = f.stat()
                images.append({"file": _nfc(f.name), "size": stat.st_size, "mtime": int(stat.st_mtime)})
        albums.append({"name": _nfc(entry.name), "images": images})
    return {"ok": True, "albums": albums}


def _derived(path, thumb):
    """缩略图和 HEIC 转 JPEG：Mac 用系统自带的 sips，其他电脑用 Pillow。结果缓存在图库里的隐藏文件夹。"""
    cache = path.parent / CACHE
    cache.mkdir(exist_ok=True)
    out = cache / (path.name + (".thumb.jpg" if thumb else ".jpg"))
    if (not out.exists() or out.stat().st_mtime < path.stat().st_mtime) and not SIPS.exists():
        try:
            with Image.open(path) as img:
                img = ImageOps.exif_transpose(img)
                if img.mode not in ("RGB", "L"):
                    background = Image.new("RGB", img.size, "white")
                    rgba = img.convert("RGBA")
                    background.paste(rgba, mask=rgba.getchannel("A"))
                    img = background
                if thumb:
                    img.thumbnail((360, 360))
                buffer = io.BytesIO()
                img.convert("RGB").save(buffer, "JPEG", quality=80 if thumb else 92)
            out.write_bytes(buffer.getvalue())
        except Exception:
            raise AlbumError("这张图片无法读取，请换成 JPG 或 PNG。")
    elif not out.exists() or out.stat().st_mtime < path.stat().st_mtime:
        args = ["/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", "80" if thumb else "92"]
        if thumb:
            args += ["-Z", "360"]
        result = subprocess.run(args + [str(path), "--out", str(out)], capture_output=True, timeout=60)
        if result.returncode or not out.exists():
            raise AlbumError("这张图片无法读取，请换成 JPG 或 PNG。")
    return out


def read(album, file, thumb=False):
    path = _image(album, file)
    ext = path.suffix.lower()
    if not SIPS.exists() and (Image is None or (ext not in MIME and not HEIF)):
        # 没有转换工具：直接给原图；HEIC 显示不了
        if ext not in MIME:
            raise AlbumError("这台电脑不能显示 HEIC 图片，请换成 JPG 或 PNG。")
        return path.read_bytes(), MIME[ext]
    if thumb or ext not in MIME:
        return _derived(path, thumb).read_bytes(), "image/jpeg"
    return path.read_bytes(), MIME[ext]


def _kind(data):
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[4:8] == b"ftyp" and data[8:12] in (b"heic", b"heix", b"mif1", b"msf1", b"heim", b"heis"):
        return ".heic"
    return None


def upload(album, name, data):
    folder = _album(album)
    if not 0 < len(data) <= MAX_IMAGE:
        raise AlbumError("单张图片不能超过 20 MB。")
    ext = _kind(data)
    if not ext:
        raise AlbumError("只支持 JPG、PNG、WEBP 和 HEIC 图片。")
    if ext == ".heic" and not SIPS.exists() and not (Image is not None and HEIF):
        raise AlbumError("这台电脑不能转换 HEIC 图片，请换成 JPG 或 PNG。")
    stem = BAD.sub("", _nfc(Path(name or "").stem)).strip(" .")[:60] or "图片"
    # 文件名前加时间，图库里按添加顺序排列
    base = time.strftime("%y%m%d-%H%M%S")
    for n in range(1000):
        target = folder / ("%s-%02d %s%s" % (base, n, stem, ext))
        if not target.exists():
            break
    target.write_bytes(data)
    return {"ok": True, "file": _nfc(target.name)}


def _to_bin(path, label):
    BIN.mkdir(parents=True, exist_ok=True)
    target = BIN / label
    if target.exists():
        target = BIN / ("%s %s" % (label, time.strftime("%Y%m%d-%H%M%S")))
    shutil.move(str(path), str(target))


def operate(req):
    op = req.get("op")
    if op == "create":
        name = _clean(req.get("name"), 40, "图库名称")
        ROOT.mkdir(parents=True, exist_ok=True)
        if _find(ROOT, name, "dir"):
            raise AlbumError("已经有叫「%s」的图库了。" % name)
        (ROOT / name).mkdir()
    elif op == "rename":
        path = _album(req.get("album"))
        name = _clean(req.get("name"), 40, "图库名称")
        if _nfc(path.name) != name:
            if _find(ROOT, name, "dir"):
                raise AlbumError("已经有叫「%s」的图库了。" % name)
            path.rename(ROOT / name)
    elif op == "delete":
        path = _album(req.get("album"))
        _to_bin(path, _nfc(path.name))
    elif op == "remove":
        path = _image(req.get("album"), req.get("file"))
        _to_bin(path, "%s - %s" % (_nfc(path.parent.name), _nfc(path.name)))
    elif op == "open":
        ROOT.mkdir(parents=True, exist_ok=True)
        path = _album(req["album"]) if req.get("album") else ROOT
        if sys.platform == "win32":  # 同事版在 Windows 上用资源管理器打开
            os.startfile(str(path))
        else:
            subprocess.Popen(["/usr/bin/open", str(path)])
    else:
        raise AlbumError("无效的图库操作。")
    return {"ok": True}
