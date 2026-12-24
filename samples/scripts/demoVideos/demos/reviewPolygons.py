"""Example demo: step through polygon annotations, filter them by type, then edit one."""

TITLE = "Review fish outlines"
DATASET = "polygons-reef-fish"


def demo(d):
    page = d.page
    following = page.get_by_role("button", name="next frame")

    with d.say("Each image in this sequence has a fish outlined with a polygon."):
        for _ in range(3):
            page.wait_for_timeout(900)
            following.click()

    barracuda = page.get_by_role("checkbox", name="barracuda")
    with d.say("Clear a type in the Type Filter to hide its outlines."):
        page.wait_for_timeout(800)
        barracuda.click()

    with d.say("Check it again to bring them back."):
        page.wait_for_timeout(500)
        barracuda.click()

    with d.say("Right-click a fish, then pick the polygon tool to edit its outline."):
        page.wait_for_timeout(500)
        page.mouse.click(700, 270, button="right")
        page.wait_for_timeout(1000)
        page.get_by_role("button", name="2:").click()
