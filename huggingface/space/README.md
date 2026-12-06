---
title: Can the robot get through?
emoji: 🤖
colorFrom: blue
colorTo: indigo
sdk: static
app_file: index.html
pinned: false
license: mit
short_description: Move things in a room so a robot can get through
tags:
- robotics
- game
- path-planning
- navigation
---

# Can the robot get through?

A free game about real rooms, by [BrainSNN](https://www.brainsnn.com). Move things in a room, send the robot, and
win up to three stars. Short routes win.

Every route and every star is a number BrainSNN's planner computes in your browser for the robot's real size:
whether it reaches the goal, how long the route is, and how much floor it can reach. Nothing is a physics or safety
result.

Six levels, one idea each:

1. **First run:** press Go and watch the robot cross a living room.
2. **Make room:** moving boxes block a doorway; clear them and the route gets 9 m shorter.
3. **Will it fit?** A wide delivery robot cannot pass a rolling shelf until you move it.
4. **Before and after:** rearrange the kitchen so a robot vacuum can reach more floor.
5. **Your own room:** film a room with your phone and plan in it.
6. **Do it for real:** the two API calls that save a room to a project, and the pilot for companies.

This Space shows the game from [brainsnn.com](https://www.brainsnn.com/world/game.html?from=huggingface), so it is
always the current version. Progress stays in your browser.

The rooms are also a dataset with Genesis World physics tests:
[slavazeph/brainsnn-practice-rooms](https://huggingface.co/datasets/slavazeph/brainsnn-practice-rooms).

Source: [github.com/slavazeph-coder/the-brain](https://github.com/slavazeph-coder/the-brain) (MIT).
