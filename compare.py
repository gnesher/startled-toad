"""Compare a native Internal All export with a crawler export on identical addresses."""
import argparse
import csv
from collections import Counter

DEFAULT_FIELDS = ["Status Code", "Title 1", "Meta Description 1", "H1-1",
                  "Canonical Link Element 1", "Indexability", "Unique Inlinks"]


def load(path, fields):
    with open(path, encoding="utf-8-sig", newline="") as file:
        reader = csv.DictReader(file)
        missing = {"Address", *fields}.difference(reader.fieldnames or [])
        if missing:
            raise ValueError(f"{path} missing columns {sorted(missing)}")
        result = {}
        for row in reader:
            address = row["Address"]
            if address in result:
                raise ValueError(f"Duplicate Address in {path}: {address}")
            result[address] = tuple(row[key] for key in fields)
        return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference")
    parser.add_argument("candidate")
    parser.add_argument("--field", action="append", help="Exact column name, repeatable")
    args = parser.parse_args()
    fields = args.field or DEFAULT_FIELDS
    reference = load(args.reference, fields)
    candidate = load(args.candidate, fields)
    shared = reference.keys() & candidate.keys()
    print(f"{len(shared)} shared addresses, {len(reference)-len(shared)} reference only, "
          f"{len(candidate)-len(shared)} candidate only")
    for index, field in enumerate(fields):
        counts = Counter()
        for url in shared:
            a, b = reference[url][index], candidate[url][index]
            counts["different" if a != b else "match" if a else "both empty"] += 1
        print(f"{field}: {counts['match']} populated matches, {counts['different']} different, "
              f"{counts['both empty']} both empty")
