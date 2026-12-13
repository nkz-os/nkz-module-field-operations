"""What a correction of a sowing's treated seed does to each of its uses (pure: no broker, no CUE)."""
import pytest

from app.services.seed_correction import Plan, plan

A, B, C = "use-a", "use-b", "use-c"



def test_without_products_the_uses_stay_and_only_the_seed_data_changes():
    p = plan({A: "completed", B: "cancelled"}, None, seed_changed=True)
    assert p == Plan(remove=(), add=(), restore=(), rebuild=(A,))  # products not asked: nothing to settle


def test_nothing_asked_nothing_done():
    assert plan({A: "completed"}, None, seed_changed=False) == Plan((), (), (), ())


def test_a_product_dropped_is_removed_a_new_one_added_the_rest_kept():
    p = plan({A: "completed", B: "completed"}, [A, C], seed_changed=False)
    assert p == Plan(remove=(B,), add=(C,), restore=(), rebuild=())


def test_the_kept_uses_are_rebuilt_when_the_lot_or_kilograms_change():
    p = plan({A: "completed", B: "completed"}, [A, C], seed_changed=True)
    assert p == Plan(remove=(B,), add=(C,), restore=(), rebuild=(A,))


def test_a_product_removed_earlier_comes_back_restored_never_created_twice():
    p = plan({A: "completed", B: "cancelled"}, [A, B], seed_changed=False)
    assert p == Plan(remove=(), add=(), restore=(B,), rebuild=())


def test_all_products_removed():
    p = plan({A: "completed", B: "completed", C: "cancelled"}, [], seed_changed=True)
    assert p == Plan(remove=(A, B), add=(), restore=(), rebuild=(), settle=(C,))


def test_removing_again_what_is_already_removed_only_settles_its_record():
    p = plan({A: "cancelled"}, [], seed_changed=False)
    assert p == Plan((), (), (), (), settle=(A,)) and not p.changed


@pytest.mark.parametrize("status", ["planned", "in_progress", None])
def test_a_use_in_any_other_state_is_left_alone(status):
    # Uses are written completed; anything else is not ours to touch here.
    with pytest.raises(ValueError):
        plan({A: status}, [A], seed_changed=False)


def test_changed_says_whether_anything_happens():
    assert not Plan((), (), (), ()).changed
    assert Plan((), (), (), (A,)).changed
