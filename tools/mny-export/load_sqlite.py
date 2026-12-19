"""Load the JSONL dump produced by MnyExport into a SQLite database (raw 1:1 copy).

Usage: python load_sqlite.py <rawDir> <out.sqlite>
"""
import json
import sqlite3
import sys
from pathlib import Path

TYPE_MAP = {
    "BOOLEAN": "INTEGER", "BYTE": "INTEGER", "INT": "INTEGER", "LONG": "INTEGER",
    "BIG_INT": "INTEGER", "MONEY": "NUMERIC", "NUMERIC": "NUMERIC", "FLOAT": "REAL",
    "DOUBLE": "REAL", "SHORT_DATE_TIME": "TEXT", "EXT_DATE_TIME": "TEXT", "TEXT": "TEXT",
    "MEMO": "TEXT", "GUID": "TEXT", "BINARY": "BLOB", "OLE": "BLOB",
}


def conv(v):
    if isinstance(v, dict) and "$b64" in v:
        import base64
        return base64.b64decode(v["$b64"])
    if isinstance(v, bool):
        return int(v)
    return v


def main(raw_dir: str, out: str) -> None:
    raw = Path(raw_dir)
    schema = json.loads((raw / "schema.json").read_text(encoding="utf-8"))
    Path(out).unlink(missing_ok=True)
    con = sqlite3.connect(out)
    for table, cols in schema.items():
        names = [c["name"] for c in cols]
        ddl = ", ".join(f'"{c["name"]}" {TYPE_MAP.get(c["type"], "")}' for c in cols)
        con.execute(f'CREATE TABLE "{table}" ({ddl})')
        ph = ", ".join("?" * len(names))
        rows = []
        with open(raw / f"{table}.jsonl", encoding="utf-8") as f:
            for line in f:
                r = json.loads(line)
                rows.append([conv(r.get(n)) for n in names])
        con.executemany(f'INSERT INTO "{table}" VALUES ({ph})', rows)
    con.execute("CREATE TABLE _columns (tbl TEXT, col TEXT, jet_type TEXT, len INTEGER)")
    con.executemany("INSERT INTO _columns VALUES (?,?,?,?)",
                    [(t, c["name"], c["type"], c["len"]) for t, cols in schema.items() for c in cols])
    views = Path(__file__).with_name("views.sql")
    if views.exists():
        con.executescript(views.read_text(encoding="utf-8"))
    con.commit()
    con.close()
    print(f"Wrote {out} ({len(schema)} tables)")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
