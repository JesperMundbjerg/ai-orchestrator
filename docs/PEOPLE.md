# The people of the world

One set of people for the whole 3D world: one body for a man and one for a woman, with one face, skin, hair and cloth. The volleyball players, the sunbathers, and the skiers on the piste, in the queue and on the lift are drawn from it. How they move is not decided here: `rally.ts`, `athleteSun.ts` and `ski.ts` do that.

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
- The file stays under 1.5 MB (`test/people.test.ts`).

## Another set of clothes or another build

A set that only one place needs gets its own file, so nobody else loads it. Its script imports `people.py`, sets `people.PEOPLE`, `people.parts` and `people.OUT`, and calls `people.main()`; `new PeopleStore(url)` loads the result and `Crowd` draws it. Keep those names, and `Crowd`'s and `PeopleStore`'s arguments, as they are. `Crowd`'s `adapt` gets the finished material: to change its shader, call the `onBeforeCompile` it has first, and give it a `customProgramCacheKey` of its own. After `begin_vertex`, `transformed` is the posed place.

## Rebuilding and checking

```
/opt/homebrew/bin/blender -b --factory-startup -P scripts/blender/people.py -- --out src/ui/world/models/people.glb
node --test test/people.test.ts
```

The same bytes every run; never edit the GLB by hand. `--fast` builds a rough one to look at; `--atlas DIR` also writes the pictures. `test/people.viewer.mjs OUT [views]` takes close pictures of the people alone, `test/people.browser.mjs` (build first) takes them in the office's world: on the piste, on the lift, at the net and on the loungers. `PEOPLE_FILM=1` films a skier coming down, `PEOPLE_COST=1` measures the GPU's time per frame (run it alone), and `WILDS_OFFICE_ROOT` points it at another build to compare with.
