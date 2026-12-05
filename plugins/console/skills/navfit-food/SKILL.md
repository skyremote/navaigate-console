---
name: navfit-food
description: Log what the user ate into their NavFit food log in BB Health, or tell them what they ate on a day. Use when they say "log lunch: chicken wrap", "I just had…", "add this to my food", send a photo of a meal, or ask "what did I eat today/yesterday", "how much protein have I had". Only works when BB Health is ticked in the Console's Setup.
---
First, before anything else: if `bb navfit` is not available (the command is not found or not known), BB Health is switched off in the Console's Setup, so tell the user to tick BB Health there and reload the plugin, and stop. Do not log the meal anywhere else.

# NavFit food log

The food log belongs to BB Health, the Console's NavFit health panel. It lives on this Mac with the
user's health data, or on their own NavFit server when BB Health runs in server mode. NavFit (the
phone app), its widget and BB Health read it. Each meal is worked out item by item (grams, kcal,
protein, carbs, fat) by a hidden bb chat about a minute after it is logged.

## Log a meal

Run `bb navfit food add "<what they ate, in their words>"`.

- Add `--meal breakfast|lunch|dinner|snack` only when they name the meal; otherwise the time decides.
- Add `--at <ISO time>` only when they say it was eaten at another time ("at 8 this morning").
- A photo: describe what you see in the words ("photo: bowl of pasta with tomato sauce and
  parmesan, about one plate"), then log those words. The phone app is the place to send the photo itself.
- Tell them it is logged and that the figures follow in about a minute. Do not make up figures yourself.
- If the figures never come, the plugin setting "NavFit chat project" may be empty: say so.

## What they ate

Run `bb navfit food list` for today, or `bb navfit food list 2026-11-28` for another day. It prints
each meal with its items, kcal and protein, the day's totals and the energy burned. Quote those
figures as they are.

## Remove a meal

Run `bb navfit food delete <id>` with the id from `food list`, only when they ask.

## Rules

- Never give advice about what or how much to eat, and never judge a meal.
- Never run `bb navfit food-result`; it is only for the estimating chat.
- Nothing from the food log is sent or posted anywhere.
