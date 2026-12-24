import json
from pathlib import Path

import pytest

from tests.shards import estimate, files_of_shard, measured, parse_shard, weights

# Test counts of the six largest browser files (2026-12).
FILES = {
    "tests/e2e/test_agent_audit_frontend.py": 51,
    "tests/e2e/test_model_answer_reader.py": 50,
    "tests/e2e/test_smoke.py": 37,
    "tests/e2e/test_agent_chat_frontend.py": 36,
    "tests/e2e/test_mobile_navigation.py": 36,
    "tests/e2e/test_agent_gmail_frontend.py": 3,
}


@pytest.mark.parametrize("count", [1, 2, 3])
def test_every_file_runs_on_exactly_one_shard(count):
    shards = [files_of_shard(FILES, index, count) for index in range(1, count + 1)]
    assert sorted(path for shard in shards for path in shard) == sorted(FILES)


def test_shards_differ_by_at_most_the_largest_file():
    many = {f"tests/e2e/test_{number}.py": number % 17 + 1 for number in range(90)}
    for files in (FILES, many):
        sizes = [sum(files[path] for path in files_of_shard(files, index, 2)) for index in (1, 2)]
        assert abs(sizes[0] - sizes[1]) <= max(files.values()), sizes


def test_the_split_does_not_depend_on_the_collection_order():
    reversed_files = dict(reversed(list(FILES.items())))
    assert files_of_shard(reversed_files, 1, 2) == files_of_shard(FILES, 1, 2)


def test_a_shard_counts_from_one_up_to_the_number_of_shards():
    assert parse_shard("1/2") == (1, 2)
    assert parse_shard("2/2") == (2, 2)
    for wrong in ("0/2", "3/2", "2", "a/b", "1/0", "-1/2", ""):
        with pytest.raises(ValueError):
            parse_shard(wrong)


def test_a_file_counts_with_its_seconds_and_an_unknown_one_with_its_tests(tmp_path):
    slow, quick, new = "tests/e2e/test_slow.py", "tests/e2e/test_quick.py", "tests/test_new.py"
    report = tmp_path / "browser.xml"
    report.write_text("<testsuites><testsuite>"
                      + '<testcase classname="tests.e2e.test_slow" name="a" time="90.4"/>' * 2
                      + '<testcase classname="tests.e2e.test_quick.TestGroup" name="b" time="2.4"/>'
                      + "</testsuite></testsuites>", encoding="utf-8")
    assert measured([report]) == {slow: 181}
    known = next(iter(json.loads((Path(__file__).parent / "fixtures/file_seconds.json").read_text(encoding="utf-8")).items()))
    assert weights({known[0]: 1, new: 40, quick: 4}) == {known[0]: known[1], new: estimate(new, 40), quick: estimate(quick, 4)}
    assert estimate(quick, 4) > estimate(new, 4), "a browser test takes longer"
