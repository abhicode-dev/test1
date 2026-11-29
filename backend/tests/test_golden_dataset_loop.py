
import json
from pathlib import Path


def test_loop_through_golden_dataset():

    # Step 1: Locate the Golden Dataset
    dataset_path = (
        Path(__file__).parent.parent
        / "test_data"
        / "golden_dataset.json"
    )

    # Step 2: Read the JSON file
    with open(dataset_path, "r", encoding="utf-8") as file:
        golden_dataset = json.load(file)

    # Step 3: Process every test case
    for golden_record in golden_dataset:

        test_id = golden_record["test_id"]
        question = golden_record["input"]
        expected_answer = golden_record["expected_output"]

        print("\n========== TEST CASE ==========")
        print("Test ID:", test_id)
        print("Question:", question)
        print("Expected Answer:", expected_answer)

    # Step 4: Verify all five records were loaded
    assert len(golden_dataset) == 5
