"""build_attrs: validation and normalisation of the types recorded as completed facts."""
import pytest

from app.services.record_types import RecordError, build_attrs


def code(op, body):
    with pytest.raises(RecordError) as e:
        build_attrs(op, body)
    return e.value.code


def test_irrigation_rounds_to_three_decimals_and_accepts_comma():
    assert build_attrs("irrigation", {"waterPerHectare": "1234,56789"}) == {"waterPerHectare": 1234.568}


@pytest.mark.parametrize("v", [0, -1, "abc", True])
def test_irrigation_needs_a_positive_number(v):
    assert code("irrigation", {"waterPerHectare": v}) == "invalid_number"


def test_irrigation_missing():
    assert code("irrigation", {}) == "missing_fields"


def test_fertilization_kg_default():
    a = build_attrs("fertilization", {"fertilizerType": " Urea ", "rate": 150})
    assert a == {"fertilizerType": "Urea", "fertilizerRate": 150.0, "fertilizerRateInput": 150.0,
                 "fertilizerRateUnit": "kg/ha"}


def test_fertilization_tonnes():
    a = build_attrs("fertilization", {"fertilizerType": "Manure", "rate": 2.5, "rateUnit": "t/ha"})
    assert a["fertilizerRate"] == 2500.0 and a["fertilizerRateInput"] == 2.5 and "fertilizerDensity" not in a


def test_fertilization_litres_use_density():
    a = build_attrs("fertilization", {"fertilizerType": "N32", "rate": 200, "rateUnit": "L/ha",
                                      "density": 1.32, "densityAssumed": True})
    assert a["fertilizerRate"] == 264.0 and a["fertilizerDensity"] == 1.32
    assert a["fertilizerDensityAssumed"] is True and a["fertilizerRateUnit"] == "L/ha"


def test_fertilization_cubic_metres():
    a = build_attrs("fertilization", {"fertilizerType": "Slurry", "rate": 30, "rateUnit": "m3/ha", "density": 1.0})
    assert a["fertilizerRate"] == 30000.0 and a["fertilizerDensityAssumed"] is False


@pytest.mark.parametrize("unit", ["L/ha", "m3/ha"])
def test_volume_needs_density(unit):
    assert code("fertilization", {"fertilizerType": "x", "rate": 1, "rateUnit": unit}) == "missing_fields"


@pytest.mark.parametrize("d", [0.49, 2.01, "x"])
def test_density_range(d):
    assert code("fertilization", {"fertilizerType": "x", "rate": 1, "rateUnit": "L/ha", "density": d}) == "invalid_number"


def test_fertilization_unknown_unit():
    assert code("fertilization", {"fertilizerType": "x", "rate": 1, "rateUnit": "lb/ac"}) == "invalid_unit"


def test_fertilization_composition():
    a = build_attrs("fertilization", {"fertilizerType": "NPK", "rate": 300,
                                      "composition": {"n": 15, "p": 15, "k": 15}})
    assert a["nitrogenContent"] == {"value": 15.0, "unitCode": "P1"}
    assert a["phosphorusPentoxideContent"] == {"value": 15.0, "unitCode": "P1"}
    assert a["potassiumOxideContent"] == {"value": 15.0, "unitCode": "P1"}
    assert a["fertilizerComposition"] == "15-15-15"


@pytest.mark.parametrize("comp", [{"n": 120}, {"n": 60, "p": 60}, {"n": "a"}, "15-15-15"])
def test_bad_composition(comp):
    assert code("fertilization", {"fertilizerType": "x", "rate": 1, "composition": comp}) == "invalid_fertilizer_composition"


@pytest.mark.parametrize("v", ["", "   ", None])
def test_text_required(v):
    assert code("fertilization", {"fertilizerType": v, "rate": 1}) == "missing_fields"


def test_text_limits():
    assert code("spraying", {"productName": "x" * 121, "productRate": 1}) == "invalid_text"
    assert code("spraying", {"productName": "a\x00b", "productRate": 1}) == "invalid_text"


def test_spraying_defaults_and_target():
    a = build_attrs("spraying", {"productName": "Glyfo", "productRate": "1,5", "target": " weeds "})
    assert a == {"productName": "Glyfo", "productRate": 1.5, "productRateUnit": "L/ha", "target": "weeds"}


def test_spraying_unit():
    assert build_attrs("spraying", {"productName": "x", "productRate": 5, "productRateUnit": "mL/ha"})["productRateUnit"] == "mL/ha"
    assert code("spraying", {"productName": "x", "productRate": 5, "productRateUnit": "oz"}) == "invalid_unit"


def test_tillage():
    assert build_attrs("tillage", {"tillageType": "roller_crimper", "depth": 12.5}) == {
        "tillageType": "roller_crimper", "tillageDepth": 12.5}
    assert build_attrs("tillage", {"tillageType": "ploughing"}) == {"tillageType": "ploughing"}


@pytest.mark.parametrize("t", ["uprooting", "Ploughing", "x"])
def test_tillage_type_rejected(t):
    assert code("tillage", {"tillageType": t}) == "invalid_tillage_type"


@pytest.mark.parametrize("d", [0, -3, 100.1, "x"])
def test_tillage_depth(d):
    assert code("tillage", {"tillageType": "ploughing", "depth": d}) == "invalid_number"


def test_haymaking_and_baling():
    assert build_attrs("haymaking", {"swathType": "raking"}) == {"swathType": "raking"}
    assert code("haymaking", {}) == "missing_fields"
    assert code("haymaking", {"swathType": "x"}) == "invalid_choice"
    assert build_attrs("baling", {"baleCount": "12", "baleType": "round"}) == {"baleCount": 12, "baleType": "round"}
    assert code("baling", {"baleCount": 2.5, "baleType": "round"}) == "invalid_number"
    assert code("baling", {"baleCount": 0, "baleType": "round"}) == "invalid_number"
    assert code("baling", {"baleCount": 2, "baleType": "cube"}) == "invalid_choice"
    assert code("baling", {"baleCount": 2}) == "missing_fields"


def test_scouting():
    assert build_attrs("scouting", {"notes": " aphids "}) == {"platformType": "manual", "notes": "aphids"}
    assert build_attrs("scouting", {"notes": "x", "platformType": "drone"})["platformType"] == "drone"
    assert code("scouting", {}) == "missing_fields"
    assert code("scouting", {"notes": "x", "platformType": "boat"}) == "invalid_choice"


def test_notes_limit():
    assert code("irrigation", {"waterPerHectare": 1, "notes": "x" * 501}) == "invalid_notes"


def test_sowing_is_not_handled_here():
    assert code("sowing", {}) == "unsupported_type"


def test_huge_and_tiny_numbers_are_refused():
    assert code("fertilization", {"fertilizerType": "x", "rate": 1e308, "rateUnit": "t/ha"}) == "invalid_number"
    assert code("fertilization", {"fertilizerType": "x", "rate": 5e8, "rateUnit": "t/ha"}) == "invalid_number"
    assert code("irrigation", {"waterPerHectare": 0.0004}) == "invalid_number"
    assert code("irrigation", {"waterPerHectare": 2e9}) == "invalid_number"
    assert code("irrigation", {"waterPerHectare": "inf"}) == "invalid_number"


def test_partial_composition_writes_question_marks():
    a = build_attrs("fertilization", {"fertilizerType": "x", "rate": 1, "composition": {"n": 7}})
    assert a["fertilizerComposition"] == "7-?-?" and a["nitrogenContent"] == {"value": 7.0, "unitCode": "P1"}
    assert "phosphorusPentoxideContent" not in a and "potassiumOxideContent" not in a


def test_organic_flag():
    base = {"fertilizerType": "x", "rate": 1}
    assert build_attrs("fertilization", {**base, "organic": True})["organicFertilizer"] is True
    assert build_attrs("fertilization", {**base, "organic": False})["organicFertilizer"] is False
    assert "organicFertilizer" not in build_attrs("fertilization", base)
    assert code("fertilization", {**base, "organic": "yes"}) == "invalid_choice"


# --- scouting: observed phenological stage (BBCH) ---------------------------------------------

PS = "phenologicalStage"


@pytest.mark.parametrize("raw,want", [(31, "31"), ("31", "31"), ("05", "05"), ("5", "05"), (0, "00"), (99, "99"), (" 7 ", "07")])
def test_scouting_stage_accepted(raw, want):
    assert build_attrs("scouting", {"notes": "n", PS: raw})[PS] == want


@pytest.mark.parametrize("raw", [None, "", "  "])
def test_scouting_stage_empty_stores_nothing(raw):
    assert PS not in build_attrs("scouting", {"notes": "n", PS: raw})


@pytest.mark.parametrize("raw", [True, False, 3.5, 12.0, -1, 100, "100", "abc", "3.5", "-4", "1e1", [31], {"a": 1}, float("nan")])
def test_scouting_stage_rejected(raw):
    assert code("scouting", {"notes": "n", PS: raw}) == "invalid_phenological_stage"


def test_scouting_without_stage_unchanged():
    assert build_attrs("scouting", {"notes": "n"}) == {"platformType": "manual", "notes": "n"}


def test_scouting_notes_still_required_with_stage():
    assert code("scouting", {PS: 31}) == "missing_fields"


def test_stage_ignored_on_other_types():
    assert build_attrs("irrigation", {"waterPerHectare": 5, PS: 31}) == {"waterPerHectare": 5.0}


def test_read_stage_three_spellings():
    from app.services.record_types import read_phenological_stage
    for key in ("phenologicalStage", "nkz:phenologicalStage", "https://nkz-os.org/ns/phenologicalStage"):
        assert read_phenological_stage({key: {"type": "Property", "value": "05"}}) == "05"
        assert read_phenological_stage({key: "31"}) == "31"
    assert read_phenological_stage({}) is None
    assert read_phenological_stage({PS: {"value": "x"}}) is None


REF = "urn:nkz:cue:acme:aplicador:7"


def test_spraying_equipment_and_applicator_use_the_official_terms():
    a = build_attrs("spraying", {"productName": "x", "productRate": 1, "machine": " ROMA-1 ", "hasOperator": REF})
    assert a["machine"] == [{"idmachine": "ROMA-1"}]  # AgriPhytosanitary.machine shape (Agrifood term)
    assert a["operator_ref"] == REF                    # written as the hasOperator Relationship
    assert "equipmentRoma" not in a and "applicatorRopo" not in a


def test_spraying_legacy_equipment_name_is_written_as_machine():
    a = build_attrs("spraying", {"productName": "x", "productRate": 1, "equipmentRoma": "ROMA-2"})
    assert a["machine"] == [{"idmachine": "ROMA-2"}] and "equipmentRoma" not in a
    a = build_attrs("spraying", {"productName": "x", "productRate": 1, "equipmentRoma": "OLD", "machine": "NEW"})
    assert a["machine"] == [{"idmachine": "NEW"}]


def test_spraying_without_equipment_or_applicator_writes_neither():
    a = build_attrs("spraying", {"productName": "x", "productRate": 1, "machine": " ", "hasOperator": ""})
    assert "machine" not in a and "operator_ref" not in a


@pytest.mark.parametrize("ref", ["Ana", "urn:nkz:cue:acme:aplicador:7 x", 7, "urn:" + "x" * 300])
def test_spraying_applicator_must_be_a_reference(ref):
    assert code("spraying", {"productName": "x", "productRate": 1, "hasOperator": ref}) == "invalid_operator"


def test_spraying_free_text_applicator_is_refused():
    # The applicator comes from the CUE master (name, NIF and card stay there), never as free text.
    assert code("spraying", {"productName": "x", "productRate": 1, "applicatorRopo": "NA-1"}) == "applicator_needs_master"
