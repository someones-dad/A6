"""packaging/notices.py: 配布の条件を満たせないライブラリを通さないことを確かめる。"""
import importlib.util
from email.message import Message
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("notices", Path(__file__).parent.parent / "packaging" / "notices.py")
notices = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notices)


class FakeDist:
    version = "1.0"

    def __init__(self, tmp_path, license_, text=None):
        self.metadata = Message()
        self.metadata["Name"] = "sample"
        if license_:
            self.metadata["License"] = license_
        self.files = []
        self._root = tmp_path
        if text:
            (tmp_path / "LICENSE").write_text(text, encoding="utf-8")
            self.files = ["LICENSE"]

    def locate_file(self, f):
        return self._root / f


def test_license_text_is_included(tmp_path):
    out = notices.python_section(FakeDist(tmp_path, "BSD-3-Clause", "Copyright Someone"), "mit")
    assert "sample 1.0 (BSD-3-Clause)" in out and "Copyright Someone" in out
    assert "Copyright (c) sample contributors\n\nmit" in notices.python_section(FakeDist(tmp_path, "MIT"), "mit")
    mit = "Permission is hereby granted, free of charge, to any person"
    assert "sample 1.0 (MIT)" in notices.python_section(FakeDist(tmp_path, None, mit), "mit")


@pytest.mark.parametrize("license_, text", [("GPL-3.0-only", "GPL"), (None, "?"), ("Apache-2.0", None)])
def test_undistributable_library_stops_the_build(tmp_path, license_, text):
    with pytest.raises(SystemExit):
        notices.python_section(FakeDist(tmp_path, license_, text), "mit")


def test_bundled_library_is_found_from_its_files():
    import markdown_it

    out = notices.collect([("markdown_it/main.py", markdown_it.main.__file__, "PYMODULE")])
    assert "markdown-it-py" in out and "fastapi" not in out
    assert "KaTeX fonts (OFL-1.1)" in out and "Mozilla Public License" in out
