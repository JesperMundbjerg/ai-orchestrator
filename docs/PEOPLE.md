# The people of the world

One set of people for the whole 3D world: one body for a man and one for a woman, with one face, skin, hair and cloth. The volleyball players, the sunbathers, the skiers on the piste, in the queue and on the lift, the fishermen, and everybody in the office (agents, helpers and the regulars) are drawn from it. How they move is not decided here: `rally.ts`, `athleteSun.ts`, `ski.ts` and, in the office, `Avatar.tsx`, `gym.ts` and `pingpong.ts` do that.

## Where things are

| Path | What |
|---|---|
| `scripts/blender/people.py` | Builds `src/ui/world/models/people.glb` from nothing. `people_body.py`: body, head, hands, hair, joints. `people_wear.py`: clothes and gear. `people_mesh.py`: shape to mesh, skin weights, unwrapping. `people_paint.py`: the colours and the relief |
| `src/ui/world/people/model.ts` | `PeopleStore`: the file, loaded by the first `use`, let go by the last `release`. `PEOPLE` is the shared one |
| `people/figure.ts` | `Figure`: one skeleton. `solve(pose)` puts hips, feet and hands where a `Pose` says; or set each bone's turn and `carry` it from the one before |
| `people/crowd.ts` | `Crowd`: any number of `Person`s in one draw call, each with their own parts, colours and pose |
| `people/shadow.ts` | The soft round shadow under somebody |
| `regions/beach/athletePeople.ts` | What players and sunbathers wear, and their bodies on the athletes' old skeleton |
| `regions/mountain/skiPeople.ts`, `skiPose.ts` | What skiers wear; how they carve, glide, push, wait and sit |
| `scripts/blender/people_office.py` | Builds `models/people-office.glb`, what the office wears. `people_office_wear.py`: shirts, a jacket, trousers, a skirt, shoes, hair, glasses, headphones, eyelids. `people_office_paint.py`: their colours |
| `people/office.ts` | What an agent's look (`look.ts`) is made of |
| `people/names.ts` | Which body goes with a name |
| `people/rig.ts` | The office's poses on these bodies |
| `people/staff.ts`, `OfficePeople.tsx` | Everybody in the office, as one crowd |

## The office

- **Who.** A name decides the body: every name the office gives is on one of the two lists in `names.ts` (`test/people-office.test.ts` checks it against `src/server/names.ts`, so a new name there needs a place here). Any other name goes by the agent's id. Everything else comes from the id, as before; a man whose look has a skirt wears shorts. Small differences between faces (nose, jaw, cheeks, width) are made in the shader, from the id too, and cost no geometry.
- **Poses.** `Avatar.tsx`, `Helpers.tsx` and `Regulars.tsx` turn the joints of a simpler body (hips 0.86 up, arms of two 0.27 halves), and tools, paddles, bottles and bars hang in or are placed by those joints. `rigPose` puts the real hands exactly where the joints have them, and lets the back, elbows, hips and knees follow. So a new pose is made on the joints as ever; say in `Bearing` what bears the person (feet, a seat, the floor, a bench, a bar) and whether the hands are free.
- **Alive.** They blink, breathe, shift their weight, and turn their heads to whoever speaks within 2.6 m. None of it asks for frames.
- **Insides.** The office draws both sides of everything (`lined` in `staff.ts`), the inner one in shade, so a sleeve, a skirt or a shoe seen into is not a hole. Under an open jacket the shirt is only its front; under a skirt are shorts.
- **Cost.** One draw call for everybody and one for their shadows, drawn from the smallest shapes. Who is out of view is neither posed nor drawn. `Crowd.join` and `leave` add and remove people; what nobody wears any more makes room when something new needs it.

## Drawing some

1. Say who they are: a `Person` is `who` (`"m"` or `"w"`), `wears` (groups of part names; each group is one instance, and people in the same group share its triangles) and `colours` (`skin`, `hair`, `main`, `accent`, `lower`, `hat`, `trim`, `iris`, …).
2. `PEOPLE.use(gl).then((model) => new Crowd(model, people, name).warm(gl, camera, scene))`, and add `crowd.mesh` to the scene. On leaving: `crowd.dispose()` and `PEOPLE.release()`, once for each `use`.
3. Each frame: `crowd.from(camera, gl)`; for each person `if (crowd.look(i, x, y, z, reach))` pose `crowd.figure(i)` and `crowd.write(i, matrix)`. Who is out of view is neither posed nor drawn.

`part:cut` is a part without what the clothes over it hide: `body_m:play`, `body_w:swim`, `head_m:ski`, `hair_short:cap`. `cut("curly", ":cap")` names a head of hair and its locks.

## Rules

- **Nothing pokes through.** Skin under clothes is cut away, and clothes that lie on the body take the body's own skin weights (`mesh.borrowed`). A new garment does both.
- **Colour comes from the person, not the atlas.** Parts are painted round one grey; the colour picture's alpha says where the second colour goes.
- **Three sizes**, chosen by how large a pixel is at the person (`SIZES` in `crowd.ts`), not by distance, so a zoom counts too. Going back takes 10 % more than coming, so nobody flickers between two. The smaller ones let clothes out by less than a pixel, so skin does not come through the larger triangles. After a change to the model, compare `swap1@0,swap1@1,swap2@1,swap2@2` in `test/people.viewer.mjs`: the two of a pair must look the same.
- **Cost.** A person near is 17,500 to 23,000 triangles, 7,100 to 9,300 further off and 2,000 to 2,600 from afar. A crowd is one draw call. The regions' budgets count everybody near at once.
- **Size.** `people.glb` stays under 1.5 MB and `people-office.glb` under 1.6 MB (their tests).

## Another set of clothes or another build

A set that only one place needs gets its own file, so nobody else loads it. Its script imports `people.py`, sets `people.PEOPLE`, `people.parts` and `people.OUT`, and calls `people.main()`; `new PeopleStore(url)` loads the result and `Crowd` draws it. Keep those names, and `Crowd`'s and `PeopleStore`'s arguments, as they are. `Crowd`'s `adapt` gets the finished material: to change its shader, call the `onBeforeCompile` it has first, and give it a `customProgramCacheKey` of its own. After `begin_vertex`, `transformed` is the posed place.

## Rebuilding and checking

```
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people.py -- --out src/ui/world/models/people.glb
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people_office.py -- --out src/ui/world/models/people-office.glb
node --test test/people.test.ts test/people-office.test.ts test/people-rig.test.ts
```

The same bytes every run; never edit the GLB by hand. `--fast` builds a rough one to look at; `--atlas DIR` also writes the pictures. `test/people.viewer.mjs OUT [views]` takes close pictures of the people alone, `test/people.browser.mjs` (build first) takes them in the office's world: on the piste, on the lift, at the net and on the loungers. `PEOPLE_FILM=1` films a skier coming down, `PEOPLE_COST=1` measures the GPU's time per frame (run it alone), and `WILDS_OFFICE_ROOT` points it at another build to compare with. `test/people-office.browser.mjs` does the same in a made-up office of 46 agents: at each craft, on the sofa, in the garden, the gym and at the table; its `PEOPLE_COST=1` also counts the frames and the page's time of a still view. After a change to the office's clothes, hair or hats, `PEOPLE_MIXES=1 node test/people.viewer.mjs OUT` puts on every mix `look.ts` can give out, in six poses from eight sides: contact sheets, and close-ups of every spot where the inside of the body or a little of what is underneath shows (`spots-*.png`, `-0` for the largest size). What is left there should be a gap between an arm and a side, or a lock of hair.
