"""Manifest 134 record khung cach ly, validator collect-all-errors."""
from __future__ import annotations

import re
from collections import Counter

EXPECTED_COUNTS = {3: 11, 4: 12, 5: 12, 6: 12, 7: 12, 8: 12, 9: 12,
                   10: 17, 11: 17, 12: 17}
_FIELDS = {"id", "grade", "subject", "objective_id", "dependencies",
           "rights_status", "publishable", "pilot"}
_ID_RE = re.compile(r"^g(0[3-9]|1[0-2])-[0-9]{3}$")
_OBJ_RE = re.compile(r"^obj-g(0[3-9]|1[0-2])-[0-9]{3}$")


def _safe_sorted(values):
    return sorted(values, key=lambda v: (type(v).__name__, repr(v)))


def generate_manifest() -> list[dict]:
    records, prev_first = [], None
    for grade in range(3, 13):
        first_id = f"g{grade:02d}-001"
        for n in range(1, EXPECTED_COUNTS[grade] + 1):
            rid = f"g{grade:02d}-{n:03d}"
            if n == 1:
                deps = [] if prev_first is None else [prev_first]
            else:
                deps = [f"g{grade:02d}-{n - 1:03d}"]
            records.append({
                "id": rid, "grade": grade, "subject": "math",
                "objective_id": f"obj-{rid}", "dependencies": deps,
                "rights_status": "unverified",
                "publishable": False, "pilot": False,
            })
        prev_first = first_id
    return records


def _cycle(nodes, dep_map):
    WHITE, GRAY, BLACK = 0, 1, 2
    color = {n: WHITE for n in nodes}

    def dfs(u):
        color[u] = GRAY
        for v in dep_map.get(u, []):
            if v not in color:
                continue
            if color[v] == GRAY:
                return True
            if color[v] == WHITE and dfs(v):
                return True
        color[u] = BLACK
        return False

    return any(color[n] == WHITE and dfs(n) for n in nodes)


def validate_manifest(records) -> list[str]:
    errs: list[str] = []
    if type(records) is not list:
        return [f"records must be list, got {type(records).__name__}"]
    if len(records) != 134:
        errs.append(f"record count must be 134, got {len(records)}")
    seen_ids, seen_objs = set(), set()
    grade_by_id, dep_map, grade_counter = {}, {}, Counter()
    for i, rec in enumerate(records):
        if type(rec) is not dict:
            errs.append(f"record[{i}] must be dict, got {type(rec).__name__}")
            continue
        keys = set(rec.keys())
        extra, missing = keys - _FIELDS, _FIELDS - keys
        if extra:
            errs.append(f"record[{i}] extra fields: {_safe_sorted(extra)}")
        if missing:
            errs.append(f"record[{i}] missing fields: {_safe_sorted(missing)}")
        rid, grade = rec.get("id"), rec.get("grade")
        if type(grade) is int and 3 <= grade <= 12:
            grade_counter[grade] += 1
        elif "grade" in rec:
            errs.append(f"record[{i}] grade must be int 3..12, got {grade!r}")
        if type(rid) is not str:
            errs.append(f"record[{i}] id must be str, got {rid!r}")
        else:
            if rid in seen_ids:
                errs.append(f"record[{i}] duplicate id: {rid!r}")
            seen_ids.add(rid)
            if not _ID_RE.match(rid):
                errs.append(f"record[{i}] id format invalid: {rid!r}")
            elif type(grade) is int and int(rid[1:3]) != grade:
                errs.append(f"record[{i}] id grade mismatch: {rid!r} vs {grade}")
            if rid not in grade_by_id and type(grade) is int:
                grade_by_id[rid] = grade
        obj = rec.get("objective_id")
        if type(obj) is not str or not _OBJ_RE.match(obj or ""):
            errs.append(f"record[{i}] objective_id format invalid: {obj!r}")
        else:
            if obj in seen_objs:
                errs.append(f"record[{i}] duplicate objective_id: {obj!r}")
            seen_objs.add(obj)
            if type(rid) is str and obj != f"obj-{rid}":
                errs.append(f"record[{i}] objective_id mismatch id: {obj!r} vs {rid!r}")
        if rec.get("subject") != "math":
            errs.append(f"record[{i}] subject must be 'math', got {rec.get('subject')!r}")
        if rec.get("rights_status") != "unverified":
            errs.append(f"record[{i}] rights_status must be 'unverified'")
        if rec.get("publishable") is not False:
            errs.append(f"record[{i}] publishable must be False")
        if rec.get("pilot") is not False:
            errs.append(f"record[{i}] pilot must be False")
        deps = rec.get("dependencies")
        if type(deps) is not list:
            errs.append(f"record[{i}] dependencies must be list")
            deps = []
        seen_deps = set()
        for d in deps:
            if type(d) is not str:
                errs.append(f"record[{i}] dependency must be str, got {d!r}")
                continue
            if d in seen_deps:
                errs.append(f"record[{i}] duplicate dependency: {d!r}")
            seen_deps.add(d)
            if type(rid) is str and d == rid:
                errs.append(f"record[{i}] self dependency: {d!r}")
        if type(rid) is str and rid not in dep_map:
            dep_map[rid] = [d for d in deps if type(d) is str]
    for g, want in EXPECTED_COUNTS.items():
        if grade_counter.get(g, 0) != want:
            errs.append(f"grade {g} count must be {want}, got {grade_counter.get(g, 0)}")
    id_set = set(grade_by_id)
    for i, rec in enumerate(records):
        if type(rec) is not dict:
            continue
        grade = rec.get("grade")
        deps = rec.get("dependencies")
        if type(deps) is not list:
            continue
        for d in deps:
            if type(d) is not str:
                continue
            if not _ID_RE.match(d):
                errs.append(f"record[{i}] dependency format invalid: {d!r}")
            elif d not in id_set:
                errs.append(f"record[{i}] unknown dependency: {d!r}")
            elif grade_by_id.get(d, 99) > (grade if type(grade) is int else 99):
                errs.append(f"record[{i}] higher-grade dependency: {d!r}")
    if _cycle(list(id_set), dep_map):
        errs.append("dependency cycle detected")
    return errs
