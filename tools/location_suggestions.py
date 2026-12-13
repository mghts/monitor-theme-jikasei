#!/usr/bin/env python3
"""Offline location candidates for Monitor Hub v1.4.1. Hub SQLite access is read-only."""

import argparse
from contextlib import closing, ExitStack
import ipaddress
import io
import json
from pathlib import Path
import re
import sqlite3
import sys
import unicodedata
import zipfile


def normal(text):
    chars = unicodedata.normalize("NFKD", text.casefold())
    return " ".join("".join(c if c.isalnum() else " " for c in chars
                            if not unicodedata.combining(c)).split())


def read_only(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def index_places(source_path, index_path):
    # Exclusive creation keeps existing indexes available for rollback.
    with index_path.open("xb"):
        pass
    with ExitStack() as stack:
        source = (stack.enter_context(io.TextIOWrapper(
            stack.enter_context(stack.enter_context(zipfile.ZipFile(source_path)).open("allCountries.txt")),
            encoding="utf-8")) if source_path.suffix.lower() == ".zip"
            else stack.enter_context(source_path.open(encoding="utf-8")))
        db = stack.enter_context(closing(sqlite3.connect(index_path)))
        with db:
            db.executescript("""
                CREATE TABLE place (
                    id INTEGER PRIMARY KEY, name TEXT, admin TEXT, country TEXT, lon REAL, lat REAL
                );
                CREATE TABLE alias (country TEXT, term TEXT, id INTEGER);
            """)
            places, aliases = [], []
            for row in source:
                f = row.rstrip("\n").split("\t")
                if len(f) < 19 or f[6] != "P" or f[7] in {"PPLH", "PPLQ", "PPLW", "PPLXH"}:
                    continue
                if not re.fullmatch(r"[A-Z]{2}", f[8]):
                    continue
                place_id = int(f[0])
                if "|" in f[1] or not -180 <= float(f[5]) <= 180 or not -90 <= float(f[4]) <= 90:
                    continue
                places.append((place_id, f[1], f[10], f[8], float(f[5]), float(f[4])))
                terms = {normal(name) for name in [f[1], f[2], *f[3].split(",")]} - {""}
                aliases.extend((f[8], term, place_id) for term in sorted(terms))
                if len(places) >= 5000:
                    db.executemany("INSERT INTO place VALUES (?, ?, ?, ?, ?, ?)", places)
                    db.executemany("INSERT INTO alias VALUES (?, ?, ?)", aliases)
                    places.clear()
                    aliases.clear()
            db.executemany("INSERT INTO place VALUES (?, ?, ?, ?, ?, ?)", places)
            db.executemany("INSERT INTO alias VALUES (?, ?, ?)", aliases)
            db.execute("CREATE UNIQUE INDEX alias_lookup ON alias(country, term, id)")
            if not db.execute("SELECT EXISTS(SELECT 1 FROM place)").fetchone()[0]:
                raise ValueError("GeoNames 文件没有可用地点")
            count = db.execute("SELECT COUNT(*) FROM place").fetchone()[0]
    print(f"{index_path}: {count} 个地点")


def lookup_place(db, country, term, limit=11):
    if term.isascii() and term.isdecimal() and len(term) < 16:
        return db.execute("SELECT * FROM place WHERE country = ? AND id = ?",
                          (country, int(term))).fetchall()
    return db.execute("""
        SELECT place.* FROM alias JOIN place USING (id)
        WHERE alias.country = ? AND term = ? ORDER BY place.id LIMIT ?
    """, (country, normal(term), limit)).fetchall()


def candidate(place, node_id, source):
    city = dict(place)
    city["source"] = source
    if node_id is not None:
        city["setting"] = f"{node_id}|{place['country']}|{place['name']}|{place['lon']:.8f}|{place['lat']:.8f}"
    return city


def lookup_ip(reader, node):
    for field in ("ipv4", "ipv6", "ip"):
        try:
            address = ipaddress.ip_address(node[field])
        except ValueError:
            continue
        if not address.is_global or address.is_multicast or address.is_reserved:
            continue
        if field == "ipv4" and address.version != 4 or field == "ipv6" and address.version != 6:
            continue
        # A missing result for one family can still have a result in the other.
        geo = reader.get(str(address))
        if geo:
            return geo
    return {}


def suggestions(places, reader, node):
    geo = lookup_ip(reader, node)
    ip_country = geo.get("country", {}).get("iso_code", "")
    hub_country = node["country_pin"] or node["country"]
    country = hub_country or ip_country
    city = geo.get("city", {})
    ip_id = city.get("geoname_id")
    ip_city = city.get("names", {}).get("en")
    # Use the conventional name prefix, e.g. North Bergen-01, US (Vendor).
    label = re.split(r"[,()]|[-_ ]\d+(?=\b|_)", node["name"], maxsplit=1)[0].strip()
    matches = lookup_place(places, country, label) if country and label else []
    from_ip = lookup_place(places, ip_country, str(ip_id)) if ip_country and ip_id else []
    by_place = {place["id"]: candidate(place, node["id"], "GeoNames") for place in matches}
    for place in from_ip:
        source = "GeoIP + GeoNames" if place["id"] in by_place else "GeoIP"
        by_place[place["id"]] = candidate(place, node["id"], source)
    return {
        "id": node["id"], "name": node["name"], "hub_country": hub_country,
        "ip_country": ip_country, "ip_city": ip_city,
        "ip_accuracy_km": geo.get("location", {}).get("accuracy_radius"),
        "candidates": list(by_place.values()),
        "more_name_matches": len(matches) == 11,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    build = commands.add_parser("build", help="从 GeoNames 全量导出构建新的本地索引")
    build.add_argument("--dump", type=Path, required=True)
    build.add_argument("--index", type=Path, required=True)
    find = commands.add_parser("find", help="按国家与地名或 GeoNames ID 查候选")
    find.add_argument("--index", type=Path, required=True)
    find.add_argument("--country", required=True)
    find.add_argument("--query", required=True)
    find.add_argument("--node", type=int)
    scan = commands.add_parser("suggest", help="读取 Hub 的公开节点，用本地 GeoIP 和地名索引给建议")
    scan.add_argument("--index", type=Path, required=True)
    scan.add_argument("--hub-db", type=Path, required=True)
    scan.add_argument("--city-db", type=Path, required=True)
    scan.add_argument("--node", type=int)
    args = parser.parse_args()
    try:
        if args.command == "build":
            index_places(args.dump, args.index)
            return
        with closing(read_only(args.index)) as places:
            if args.command == "find":
                result = [candidate(place, args.node, "GeoNames") for place in
                          lookup_place(places, args.country.upper(), args.query, limit=100)]
            else:
                import maxminddb
                with closing(read_only(args.hub_db)) as hub, maxminddb.open_database(args.city_db) as geo:
                    rows = hub.execute(
                        "SELECT id, name, country, country_pin, ipv4, ipv6, ip FROM node "
                        "WHERE public = 1 AND (? IS NULL OR id = ?) ORDER BY id", (args.node, args.node))
                    result = [suggestions(places, geo, row) for row in rows]
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, sqlite3.Error, ValueError, ImportError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
