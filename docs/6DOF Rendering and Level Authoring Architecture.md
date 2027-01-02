# 6DOF Rendering and Level Authoring Architecture

**Developer handoff — 2026-12-30 (revised: campaign transport, diegetic loading boundaries and cross-level progression)**

This is a consolidated engineering brief from the design conversation, not a verbatim transcript. It is intended to guide an AI coding agent working on the existing browser-based 6DOF engine. It covers the screen-space distortion system, a segment-aware direct lighting system, indirect lighting, materials, a new level editor and compiler, generalized spatial geometry and gameplay authoring, a dedicated Mission Designer for the story designer, and a temporary RDL import path.

## 1. Objectives and constraints

- Preserve the fast-paced, confined, freely rotating 6DOF experience. Performance and visual payoff take precedence over feature completeness.
- Leverage the existing convex-segment/portal architecture and consolidated wall geometry. Avoid introducing one draw call per segment or per light.
- Extend existing systems rather than create parallel implementations where shared infrastructure is useful.
- Campaign-first gameplay is a core requirement: a persistent interconnected world, with quests, acquired capabilities, world changes and optional areas spanning multiple revisitable levels. Levels are loading/spatial units, not independent gameplay sessions; "region" has no technical meaning and is informally some part of a level. Partition these units using intentional in-world transport mechanisms (especially hyperloops and elevators) that provide asynchronous loading time; seamless continuous streaming is not an initial requirement.
- All future production levels will be authored in a new format. RDL compatibility is a development/import convenience, not a permanent architectural constraint. Preserve the convex-segment/portal model, but remove fixed legacy field layouts, numeric type restrictions and flag overloading from the authoring schema.
- Prefer inexpensive approximations with a clear upgrade path. If an effect cannot be done cheaply enough or is visually unimpressive, omit or defer it.
- Keep editor data expressive and runtime data optimized. Treat compilation as a normal part of level development.
- Keep existing assets, runtime behavior and renderer toggles functioning during migration. No wholesale rewrite before inspecting the actual code.
- Do not add runtime AO, SSR, expensive real-time GI, universal dynamic shadow maps, motion blur or other unrelated effects as dependencies. These have already been considered and are not compelling enough for this game.

### Starting point, as described by the project owner

The existing engine uses three.js r187, Lambert-based materials, baked per-vertex wall lighting, a native headlight and dim ambient fill, and custom dynamic lighting. Moving/projectile/explosion/flare/robot/powerup light sources contribute per-pixel illumination on walls, with a global selection capped at approximately 48 nearby lights. Models currently receive a coarse brightness approximation from those sources plus per-pixel headlight illumination. Confirm these details against the repository before changing anything.

Already implemented or described: consolidated wall quads, per-texel emissive maps, normal maps, roughness encoded in existing texture data, geometric labels/decals, deterministic geometric deformation, volumetric lighting, particles, projectile trails, bloom, and tone mapping. Do not reimplement these from scratch.

## 2. Target architecture

```
Global asset registry
  textures -> material definitions -> model definitions
                |
Level authoring data (segments, portals, layered sides, entities, volumes,
                      prefabs, groups, events/actions)
Mission/campaign assets (objectives, narrative, transport routes, state, event bindings)
                |
          level compiler
                |
  geometry batches + material references/composites
  generated light entities + static light visibility
  baked indirect lighting + object irradiance
  collision/portal data + flattened prefabs + runtime event bindings
  validated mission/objective definitions and narrative references
  stable-ID/index mappings + dependency manifest
                |
        compiled runtime level
                |
  CPU gameplay and spatial systems
    |                    |
  light data/lists    distortion emitters and volumes
    |                    |
  GPU direct lighting + scene/depth rendering
                          |
                distortion vector buffer
                          |
                distortion compositing
                          |
                   bloom/output/HUD
```

The exact integration points must follow the current renderer and postprocessing implementation. Preserve existing behavior and work incrementally.

# A. Screen-space distortion

## 3. General-purpose distortion subsystem

Heat haze is one application of screen-space distortion, not a separate competing subsystem. Implement a general compositor with multiple sources of displacement.

Render the world into a scene color target and maintain access to opaque scene depth. Render distortion contributions into a separate vector target. Composite by sampling the scene color at a displaced UV coordinate. Do not read and write the same color texture simultaneously.

Conceptual fragment shader:
```glsl
vec2 delta = readDistortion(vUv); // signed UV displacement
vec2 sampleUV = clamp(vUv + delta, vec2(0.0), vec2(1.0));
vec4 color = texture(sceneColor, sampleUV);
```

- Prefer signed RG half-float where supported, with zero as neutral. RGBA half-float or a documented encoded fallback is acceptable if the target platform cannot render/blend the preferred format.
- Use additive vector accumulation where supported; overlapping emitters can reinforce or cancel each other. Clamp excessive displacement and handle edges gracefully.
- Define strength consistently (e.g. logical pixel displacement converted to UV, or normalized UV offset with aspect correction). Do not assume a fixed resolution.
- Start with a half-resolution distortion target; test full/quarter resolution and depth-aware upsampling if artifacts warrant it.
- Respect scene depth so hidden sources do not warp intervening opaque surfaces. A destination depth test alone does not prevent sampling foreground pixels; reject or soften displaced samples at depth discontinuities as needed.
- Scene color and distortion depth must correspond to the same camera and frame. Depth must be reconstructed/linearized correctly for the comparison. Do not attach mismatched-resolution depth buffers.
- Start with distortion before bloom and tone mapping/output conversion, keeping the HUD unaffected. Check transparent particle/volume ordering in the actual renderer; decide whether individual effects should distort or be drawn over particles. If volumetric lighting is composited separately, choose an ordering that avoids warping foreground scatter incorrectly.
- Skip distortion rendering/compositing when no visible emitter contributes.
- Do not create physical displacement or GPU-to-CPU readbacks as part of this effect.

### Emitter concepts

Geometry or a bounded volume answers **where** distortion occurs; a procedural function, texture or field answers **how** the scene is displaced.

```ts
// Illustrative authoring/runtime API, not a mandatory exact implementation.
interface DistortionEmitter {
  id: string;
  kind: 'heat' | 'shockwave' | 'cloak' | 'forceField' | 'projectile';
  transform: Transform;
  shape: VolumeShape | SurfaceShape;
  strength: number;
  falloff: number;
  noiseScale?: number;
  flowSpeed?: number;
  age?: number;
  lifetime?: number;
}
```

Sources may be:
- Material-defined (lava, hot panels, vents): instantiate from actual surface geometry and UV placement.
- Model-defined (cloak, exhaust, energy components): attach to object geometry or transforms.
- Gameplay-defined (explosion, projectile impact, force field ripple): dynamically instantiate and dispose.

## 4. Heat haze: world-space volumetric distortion

Camera-facing billboards are a poor primary representation for a 6DOF environment. The player can roll, approach from arbitrary directions and fly through the heat source. Use a world-space bounded volume.

For heat-emitting sides, generate a convex prism or equivalent bounded shape extending into the segment along a configured direction. Default to the inward-facing side normal rather than global up. Allow an author override for vents and directional flow. Handle nonplanar/deformed geometry using the actual compiled surface representation or a conservative proxy.

Suggested material defaults:
```ts
interface HeatEmission {
  enabled: boolean;
  depth: number;         // world units
  strength: number;      // defined by distortion unit convention
  noiseScale: number;
  flowSpeed: number;
  densityFalloff: number;
  direction?: Vec3;     // optional override in a defined coordinate space
}
```

Per affected pixel:
1. Reconstruct a camera ray.
2. Find entry and exit intersections with the heat volume.
3. Clamp the entry to the camera/near plane when inside the volume and the exit to the nearest opaque scene surface.
4. Sample animated world-space turbulence. Start with one midpoint or a few stratified samples; multiply/accumulate by density and path length.
5. Project the turbulence into camera/screen XY as appropriate, write the displacement vector.
6. Smooth density near volume edges to avoid hard boundaries; animate the field along a world-space flow direction.

Use tileable 3D noise, procedural 3D noise, or a cheap combination of projected 2D noise. Keep the field spatially coherent when the ship rolls. The analytic path-length approximation is not physically exact refraction; it is a deliberate visual approximation. Only upgrade to heavier ray marching if the visual difference is worthwhile.

### Reuse the existing volumetric lighting system

Inspect the actual implementation before refactoring. Share volume registration, geometry/proxies, visibility culling, ray intersections, depth clipping, density and noise helpers wherever appropriate.

- Scattering integration outputs light/color/transmittance.
- Distortion integration outputs signed XY displacement.
- A volume may contribute to either or both (e.g. illuminated hot steam).
- Share traversal/samples or use multiple render targets only if it actually saves work. Do not force all volumes through a universal expensive shader when their algorithms or resolutions differ.
- Separate specialized passes are a valid first implementation; a common volume representation is more important than a common GPU pass.

## 5. Explosion shockwaves

Use dynamically created, expanding radial distortion. Start with a procedural ring or shell, requiring no distortion texture. Use a world-space origin, age, wave radius, thickness, falloff and intensity; render a bounded proxy, accounting for the camera being inside and for scene occlusion.

```ts
interface Shockwave {
  id: string;
  origin: Vec3;
  originSegmentId: number;
  startTime: number;
  initialRadius: number;
  expansionSpeed: number;
  thickness: number;
  lifetime: number;
  distortionStrength: number;
  impulseStrength?: number; // optional physics consumer
}
```

Combine with existing particles, dynamic light flash and bloom. Tune wave timing and displacement to emphasize the explosion without impairing combat visibility.

### Tunnel constraint (optional upgrade)

A simple spherical wave does not know about walls; screen depth rejects hidden effects but does not model propagation around corners. Begin with cheap spherical/segment-masked effects. If bleeding or behavior is noticeable, use the portal graph to approximate propagation:

- Origin segment: expanding spherical wave.
- Open portals: compute a wave arrival time from the source or preceding portal; propagate to neighbor segments with delay and attenuation.
- Solid walls and closed doors: block propagation; branch through multiple open portals.
- Store per-segment/portal arrivals, entry position, direction and strength. Use a priority queue or bounded traversal, limit distance/lifetime, and avoid repeated cycles. Earliest arrival is sufficient for the first implementation.
- Render only in reached segments with the appropriate local front timing. Portal-based travel approximates diffraction, not actual fluid dynamics.
- Reflections, chamber expansion and confinement are optional later polish, not prerequisites.

Physics is a separate CPU consumer of the same shockwave definition. If desired for the original gameplay, apply a coarse radial/directional impulse when the front crosses an object (once per wave/object or per defined event), not by sampling a GPU displacement field. Preserve existing damage/knockback behavior unless explicitly changing it; avoid double-applying impulses. Visual force need not imply physical force.

## 6. Other distortion applications (later, cheap only)

- Cloaking: render displacement using the model silhouette and normals/noise, depth-aware against opaque geometry. Decide how a cloaked model participates in depth to avoid self-occlusion.
- Force fields: use side geometry with directional noise or procedural impact ripples.
- Hyperfast projectile shockwaves: moving bounded procedural field, with sensible caps.
- Exhaust, hot machinery and energy weapons: reuse heat or radial sources.
- Refraction is screen-space approximation, not general physically correct transparency.

# B. Segment-aware lighting

## 7. Direct lighting: unified custom light system

Keep the existing custom lighting shader and extend it. Native three.js lights are not inherently required for either moving or stationary lights; they are a convenience for built-in shader integration and shadows. Initially retain the native headlight until the custom system has feature parity. Avoid introducing dozens of additional native PointLights.

Static and dynamic lights share a common runtime representation:
```ts
interface Light {
  id: number;           // stable table slot or validated handle
  position: Vec3;
  color: LinearRGB;
  intensity: number;
  range: number;
  type: 'point' | 'spot' | 'surface';
  direction?: Vec3;
  innerCone?: number;
  outerCone?: number;
  enabled: boolean;
  sourceEntityId?: number;
  segmentId: number;
}
```

Surface lights may initially be point/spot approximations positioned just inside the wall and directed toward the room. Do not require true area-light integration. Use current attenuation/normal conventions for visual continuity, then tune range/falloff as needed.

### Segment-local light lists, not a global 48-light cap

Reinterpret the original cap as a maximum per segment. Start with a configurable cap (48 for parity); measure typical counts and consider 16 or 32 if sufficient. Total lights across the entire level may be far higher.

Use GPU-readable data:
1. Light property table: position, linear RGB intensity, range, direction/type and other required parameters; each light stored once.
2. Segment light index tables: list of IDs and count for each segment. Static and dynamic lists should be independently maintainable.
3. Segment ID attribute on consolidated wall/door/decal vertices, passed flat to the fragment shader. Ensure vertices shared across segment boundaries are duplicated where necessary so each primitive has an unambiguous ID.

Illustrative GLSL3 pseudocode:
```glsl
flat in int vSegmentId;
int count = getSegmentLightCount(vSegmentId);
for (int i = 0; i < MAX_SEGMENT_LIGHTS; ++i) {
    if (i >= count) break;
    int id = getSegmentLightId(vSegmentId, i);
    Light light = getLightData(id);
    // Range and optional cone rejection before expensive work.
    direct += evaluateLight(light, worldPos, normal);
}
```

Implementation options: three.js DataTexture(s), integer ID texture + texelFetch, or exact integer encoding in supported float textures with nearest filtering/no mipmaps. Verify actual WebGL2/device limits; pack tables across rows as needed. Use a fixed count/cap to avoid shader recompilation when lights appear/disappear. Never sample invalid IDs. A 2,000 x 48 x 16-bit index table is ~188 KiB before count and property metadata; validate maximum ID and texture dimensions.

Preserve geometry batching; do not introduce per-segment draw calls just to set uniforms. GPU lookups introduce bandwidth and divergent-loop overhead, so performance gain is not guaranteed; benchmark against the existing global list.

### Budget selection
- Static candidates can be prioritized during compilation; dynamic candidates updated as needed.
- Reserve room for impactful transient sources; consider shared or separate budgets with a combined cap.
- Rank by estimated contribution, distance/range, intensity and stability, not distance alone. Prefer stable deterministic tie-breaking/hysteresis to avoid flickering lists.
- Report per-segment overflows in the editor and diagnostics.

## 8. Where stationary lights originate

Generate static light entities from emissive materials and placed lights.

**Visible emissivity and environmental light emission are separate controls.** A bright label or tiny robot eye may be self-luminous and contribute to bloom without lighting the whole room.

Material/asset import can identify connected luminous regions in the emissive map, thresholding and weighting by linear luminance and/or the configured emission mask. Cache region centroid, extent and color once per source map. For each side instance:
- Map the region into world-space using that layer's effective UVs, rotation, scale, tiling and actual triangle mapping.
- Handle repeated, clipped and occluded regions; account for the final visible material composite.
- Offset inward by a small epsilon to avoid self-intersection.
- Approximate a large area with one or a few aggregated sources. Merge nearby emitters, cap generated sources, and let designers override placement or disable automatic generation.
- Use configured intensity and range; area, average color and brightness can inform defaults but are not intrinsically physical radiometric units.

Automatically generating lights from existing fixture/lava textures is desirable. Legacy texture lighting metadata can seed defaults during migration. Do not assume every emissive texel should be a light.

Robot/model emissivity can similarly generate a small number of attached authored or derived light emitters. Update their transformed positions and segment associations; include only meaningful environmental emitters. Preserve emissive appearance independently. Optional exclude-self lighting where visually warranted.

## 9. Static light visibility precomputation

Compile light-to-segment visibility; store the inverse segment-to-light lists. This is baking **visibility**, not baking direct illumination. Light intensity/color/flicker can change at runtime without rebuilding paths as long as source geometry/range constraints remain valid.

Algorithm:
1. Start in source segment with a point or directional coverage volume and finite range.
2. Walk open portals, rejecting out-of-range segments.
3. Clip a conservative light visibility cone/frustum through successive portal polygons. Connectivity alone does not prevent light traveling around corners.
4. Record segments and optionally sides with nonempty visibility.
5. Track distinct portal paths or conservative coverage; don't discard alternate paths solely because a segment was seen before. Bound traversal.

Doors and destructible walls: derive visibility dependencies on portal states, or invalidate/recompute only affected light neighborhoods when topology changes. Consider both normally-open and potentially-open states when compiling. A path is active only when its required portals are open; alternate paths are OR alternatives. A first implementation may rebuild affected lists on door transitions, not every frame.

Segment-only visibility is coarse: a partially visible segment can still receive illumination on occluded pixels, and moving objects cannot cast real shadows just from the list. Per-side lists, finer masks/ray tests or selective shadows are optional improvements. No universal shadow maps required.

## 10. Moving light assignment

Use existing object segment tracking. Avoid exact portal traversal for every moving source every frame unless benchmarking shows it is cheap and worthwhile.

- Precompute conservative reachable segment neighborhoods, optionally with minimum distance bounds, for common maximum ranges.
- At runtime retrieve the neighborhood for a source's current segment, filter against actual range and current portal state or cached conservative candidates.
- Cache membership and recompute on segment transitions, radius increases, door changes, or meaningful movement as needed. Movement within a segment may change visibility/range; do not treat cached membership as exact.
- Explosions: calculate candidates once at creation using their maximum intended range; retain membership until expiry if safe.
- Flares, projectiles, glowing robots: update positions every frame; update memberships only as needed.
- Accept occasional small transient light leaks if fixing them is too costly, but avoid obvious cross-wall illumination.

Maintain reverse registrations per light to efficiently remove old memberships. Avoid allocation-heavy loops. Update only dirty data where practical; if DataTexture uploads are full-size, profile and choose practical layout/update strategies.

## 11. Per-pixel lighting for moving models

Robots, powerups and reactor components should consume the same light tables as walls without separate light search or per-object traversal.

- Walls/decals: flat per-vertex segment ID.
- Non-instanced models: segment ID uniform set per draw/object (ensure shared material uniforms are updated correctly).
- Instanced models: instance attribute or equivalent lookup.
- For an object straddling a portal, initially use its current physics segment; only implement blending/union of lists if popping is noticeable.
- Transform normals and light positions into consistent coordinate spaces.
- Preserve emissive, albedo, opacity, normal mapping and the headlight during rollout.
- Additional cost is primarily fragment lighting/table lookups, not duplicate CPU light selection.
- Ensure generated object lights do not mistakenly self-light when exclusion is desired.

## 12. Indirect lighting

Do not require baked direct vertex illumination in the new authoring format. Keep the existing per-vertex interpolation mechanism and use it for low-frequency indirect illumination.

For the new compiler, start with ambient fill and/or a cheap optional offline indirect bake. A future one- or two-bounce approximation can accumulate reflected diffuse light and color bleeding, respecting portals/occlusion. Store linear RGB indirect vertex values. Bake simple object irradiance at segment centers and/or portal sample points; interpolate between them to avoid abrupt model brightness changes. If a bake is not implemented yet, use configurable level ambient plus segment overrides.

Runtime conceptual combination:
```glsl
// In linear space; integrate with existing material pipeline.
vec3 illumination = indirectIrradiance + directIrradiance;
vec3 diffuse = albedo * illumination;
vec3 outputColor = diffuse + emissive + specular;
```
Define accumulation and scaling clearly to avoid applying ambient, emissive or light contributions twice. Tone-map only at the intended stage.

For imported legacy test levels only, optional residual approximation:
```ts
residual = max(0, legacyBaked - estimatedStaticDirectAtVertex);
```
Compare equivalent linear lighting units, matching normals and attenuation as closely as possible. This is not true indirect light and cannot recover information lost in clipping/quantization. Retain original baked values for A/B testing. Do not use this migration approximation as the basis of new levels.

Baked indirect light cannot automatically respond to every destroyed light or closed door. Initially use a tolerable approximation (small indirect contribution or grouped overrides); dynamic GI is out of scope.

# C. Level/material authoring and compilation

## 13. Global materials, textures and instances

A texture is image data; a material is a reusable description of surface behavior. Define global assets independent of levels, referenced by stable IDs. Allow optional local materials for unique/custom levels only if the need arises.

```ts
interface MaterialDefinition {
  id: string;
  albedoMap?: AssetRef;
  normalMap?: AssetRef;
  heightMap?: AssetRef;     // optional authoring input
  emissiveMap?: AssetRef;
  roughnessMap?: AssetRef;
  albedoColor?: LinearRGB;
  emissiveIntensity: number;
  normalStrength: number;
  roughness: number;
  opacityMode?: 'opaque' | 'mask' | 'blend';
  lightEmission?: LightEmissionDefinition;
  heatEmission?: HeatEmission;
  animation?: MaterialAnimation;
}
interface LightEmissionDefinition {
  enabled: boolean;
  intensity: number;
  range: number;
  colorMode: 'fromMap' | 'override';
  color?: LinearRGB;
  directionality?: 'omni' | 'inward' | 'spot';
  maxSources?: number;
  regionThreshold?: number;
}
```

Define defaults and schema versions; validate references and units. A level side references a material instance with optional overrides (emissivity, emission, heat, initial enabled state, animation, triggers, etc.). Reuse assets; do not duplicate texture files for dim/red/broken variants.

### Normal/height map policy
- A height map is one scalar channel; a tangent-space normal map represents orientation (three components, two independent for positive-Z normals).
- Prefer authoring from height maps if convenient and deriving normal maps offline at asset/level compilation. Avoid runtime finite-difference height sampling (typically 3 samples for forward differences) unless justified.
- A two-channel normal can reconstruct Z via sqrt(max(0, 1 - dot(xy,xy))). Normalize as needed after filtering/reconstruction.
- Potential compiled packing: RG normal XY, B roughness, A scalar emissive intensity. This is only valid if emissive color can be derived elsewhere and alpha/opacity requirements are separately represented. Preserve existing alpha sentinels and semantics until migrated deliberately; don't silently reinterpret them. Use linear/non-color data for normals, roughness and masks.
- Evaluate normal mapping after off-axis stationary per-pixel lights exist. Current headlight-dominated lighting may make normals appear unremarkable. Keep the normal toggle; do not add expensive parallax mapping as a prerequisite.

## 14. Primary/secondary materials and layering

Replace hardcoded primary/secondary texture references with ordered material layers. Start with two UI layers (base and overlay); allow a future extension without requiring arbitrary layer counts at runtime.

```ts
interface MaterialLayer {
  materialId: string;
  uv: Vec2[]; // per-side vertices or a documented mapping transform
  blendMode?: 'normal' | 'add' | 'multiply';
  overrides?: MaterialOverrides;
}
interface Side {
  id: string;
  layers: MaterialLayer[];
  // Portal connection is resolved from first-class PortalDefinition endpoints.
  // Do not infer collision/openness from color alone.
}
```

Each layer independently specifies UV orientation, repeat/scale/offset and maps. Define opacity/mask behavior. Composite color in linear space; combine normal vectors using an appropriate normal blending method and renormalize (account for transformed tangent bases); blend roughness and emissivity according to visible coverage. Keep geometric decals as actual separate geometry where they add depth.

Static composites can be compiled, cached and pooled by layer identities, effective relative UV transforms, blend modes, resolution and relevant overrides. Preserve runtime tiling if possible. Where a unique UV arrangement requires face-space baking, trade quality/memory against runtime samples; do not blindly create a full-size texture per side.

- Static markings, grime, hazard stripes: favor reusable precomposed maps.
- Animated displays/flowing lava, independent UV animation, destructible layers: runtime blending or precompiled variants.
- Keep dynamic layer material IDs/UVs in batched geometry; use existing atlas/array strategy or extend it. Avoid per-side material draw calls where possible.
- Prevent atlas bleed with padding/mip-safe layout or texture arrays; test texture filtering and alpha edges.
- Generate environmental emitters from final visible layers or a correctly masked representation, not hidden base emissivity.

## 15. Level editor: authoring controls

Global material editor:
- Texture/asset selection, preview with movable off-axis light and toggleable normal/emissive views.
- Albedo, normal strength, roughness, emissivity, opacity/alpha mode.
- Environmental emission enable, intensity, color mode, range, directionality, generated-source cap; preview generated centers and extent.
- Heat volume enable, depth, strength, noise scale/speed/falloff, direction override and volume preview.
- Material animation, defaults/variants; asset dependency validation.

Level editor:
- Create/split/extrude/connect original convex segments; edit vertices and side geometry; explicit portal link, door/wall state and collision. Keep 6DOF orientation independent of world up.
- Select side layers, adjust UVs independently, apply or copy material overrides; place geometric decals.
- Place standalone point and spot lights, optional surface proxies. Properties: linear color, intensity, range, direction/cone, optional falloff profile, enabled state, animation/flicker, trigger/group, destructibility, volumetric contribution. Shadow option is future/experimental, not required.
- Allow overrides of auto-generated light/heat settings per side and model instances.
- Place atmospheric volumes if needed: fog/scatter/distortion density, color, falloff and shape, with level defaults. Do not force fog into every segment.
- Segment controls: ambient/indirect override and optional atmospheric override. Segment ID and connectivity are spatial metadata; direct lighting values are generated, not hand-painted.
- Level settings: ambient/darkness floor, exposure, bloom, indirect bake settings, default atmosphere; keep runtime performance budgets as engine/compiler defaults rather than arbitrary per-level quality knobs.
- Expose explicit portal selection/permissions and barrier states, geometry and collision previews, modifier stacks, entity/component inspector, event/action bindings, groups, prefab placement/connection and destructible region configuration as corresponding runtime support arrives. See §16 for phase priorities.
- Initial editor can be functional rather than polished. Reuse runtime renderer for live lighting preview; incremental/recompile-on-demand for baked data.

Diagnostics:
- Combined, direct-only, indirect-only, emissive-only, unlit, normals.
- Static/dynamic lights and generated source bounds.
- Portal visibility and affected-segment/side overlays.
- Per-segment active/candidate light counts, overflow heatmap.
- Distortion/volume bounds, distortion buffer view, depth visibility.
- Bake status, cache validity, geometry/texture memory, draw calls, CPU/GPU timings.
- Topology validation, portal channel/state overlay, collision proxies, original cage vs compiled geometry, event bindings/cycles, group membership and prefab reference diagnostics.

### 15.1 Editor design philosophy and workspaces

Optimize the editor for building navigable spaces quickly and progressively refining them, rather than making the designer manipulate individual vertices as the primary construction method. Provide three levels of abstraction: macro (room layout, tunnels, mission flow), intermediate (materials, lighting, decor, encounters), and micro (vertices, UVs and detailed adjustments). A designer should be able to build an entire playable original level without individually editing vertices.

Use four interconnected workspaces, backed by shared assets, stable IDs, validation, selection/focus and undoable commands:
- **Level Designer:** geometry, portals, environments, entity placement and connections.
- **Material Designer:** surface parameters, emissive light/heat generation and previews.
- **Entity Designer:** reusable templates, components, models and interactive behavior.
- **Mission Designer:** objective/quest progression, narrative, level/campaign state and events. The owner's brother is the story designer; keep this workflow approachable without requiring him to write code or edit geometry.

Use the existing renderer for the 3D workspaces and live playtests where practical. Keep files divided by responsibility so the geometry designer and story designer can collaborate without repeatedly editing the same file. An initial inspector/forms implementation is sufficient; polished drag-and-drop tools can follow. Avoid cloning any existing editor's UI; implement an original interface appropriate to the engine.

### 15.2 Geometry construction workflows

**Face extrusion (essential):** select an exposed side and drag or enter a length to create a new cell connected by a canonical portal. Preview side orientation, dimensions, occupied volume, inherited materials and resulting connectivity before committing. Reuse shared vertex IDs and make new side/portal IDs unambiguous. Preserve or explicitly reset inherited layer UV/material settings; don't copy unrelated triggers or mission bindings by accident.

**Parametric tunnel builder (high priority):** start from a selected side or an unconnected cross-section. Controls: total length, segment count or maximum segment length, horizontal/vertical curvature relative to the local frame, starting/ending width and height, roll/twist, cross-section, deterministic irregularity and default material assignment. Allow preview and adjustment before applying. Later support editable spline paths with stable cross-section frames (parallel transport/minimal twist or explicit orientation controls) to avoid abrupt orientation flips in 6DOF. Generate supported convex connected cells, validate each cell and check unintended intersections/clearance. If a curve is too tight or excessive twist makes a cell invalid, suggest more segments or gentler curvature rather than emitting invalid geometry.

**Bridge two exposed sides (high priority):** choose two compatible faces and automatically generate a connected passage. Interpolate positions, orientation, width/height and twist; offer segment count, curvature/tangent controls and vertex correspondence preview. Match endpoints exactly and establish both links. Initially restrict to compatible cross-sections; changing vertex counts requires explicit transition geometry. Validate convexity, portal alignment, intersections and clearance before commit.

**Room/chamber generators (high priority):** rectangular multi-cell rooms, shafts, junctions and airlocks first; radial rooms, domes, rings or branching layouts after supported topology permits them. Controls include overall size, subdivision spacing, openings/connection points, cross-section and default materials. Construct rooms as assemblies of supported convex cells, not arbitrary concave cells. Preview and select the generated group for further modification. Do not require arbitrary polyhedron runtime support to provide useful initial generators.

**Structural editing primitives:** create, split, extrude, connect, disconnect, duplicate, rotate, translate and resize cells; optionally merge compatible neighbors only when the result is valid and no references are orphaned. Support explicit vertex welding/portal matching with tolerance, preview and undo. Moving a shared vertex affects the adjacent geometry consistently; show the impacted cells and validate before applying. When topology changes, either preserve stable references or offer an explicit remapping/repair workflow.

### 15.3 Selection, transforms and snapping

Selection modes: vertex, edge, side, segment and entity. Make multi-selection, click/box selection, additive/subtractive selection, focus, grow/shrink and invert consistent across modes. Convenience selections include connected segments, coplanar sides, sides with the same material, entities by type/template and named groups. Support hide/show and isolate selection; hidden geometry remains part of the actual level.

Transform gizmos and numerical entry:
- World-space grid and axes.
- Local segment/selected-side frame for a corridor at arbitrary orientation.
- Vertex, edge and face-center snapping, angle increments, grid-free movement.
- Translate/rotate/scale where valid, pivot at selection center, individual element or designated origin; local/world toggle.
- Duplicate/mirror with explicit winding, portal, UV, orientation and reference handling. Mirroring is a destructive authoring operation, not an unchecked negative runtime scale.

### 15.4 Materials, UVs and procedural detailing

- Material painter: select a layer and brush over sides; apply to selection, flood-fill connected compatible surfaces, replace material throughout selected scope or level, copy/paste layer stacks and overrides.
- Automatic UV alignment across adjacent sides and along a tunnel; support consistent texture density in world units, projection by local frame, seams, per-layer rotation/scale/offset and reset. Avoid stretching/corrupting other layers when editing one. UV alignment across nontrivial curvature may need a seam; show it rather than silently distort mappings.
- Surface detail placement: snap geometric decals, lights, pipes, vents and machinery to sides with orientation aligned to the local normal/tangent; spacing, offset, rotation and optional deterministic variation.
- Repeat along path or connected sides: distribute support beams, fixtures and decorative objects by world-space distance, follow local curvature and orientation, cap generated instances and avoid placing collidable parts in flight-critical space.
- Procedural detailing brushes: seeded deformation/noise, material variation and decorative instance scattering on selected regions. Preview and keep a reproducible modifier or bake into authored data; respect portal/collision boundaries.
- Prefab browser: thumbnails/search/tags, insert and snap via named connection ports, rotate/mirror safely, linked or detached mode. Small fixtures and door/secret/destructible assemblies are as useful as complete rooms. Start with a few original templates and copy/paste, not an elaborate asset ecosystem.

### 15.5 Navigation and visualization

- Free-flight perspective camera using existing 6DOF controls (editor camera can be unconstrained); orbit/focus selection and orthographic top/front/side views are optional supplements.
- Wireframe, solid/textured unlit and full rendered modes; adjustable clipping plane/slab, transparent geometry, hide/isolate. Use selection overlays so rear geometry does not become accidentally selected; offer explicit select-through mode.
- Portal-distance isolation: show selected/current cell and cells within N portal hops, with an option to ignore or respect closed barriers. This is an editor view only, not game visibility state.
- Automap-style overview and connectivity graph independent of physical positions; selecting a graph node/edge focuses the corresponding cell/portal in 3D. Show starts, exits, locked regions, branches/loops, secrets, breakable links and unreachable cells. Later overlay key/door/objective dependencies and candidate escape routes, distinct from geometry visibility.
- Persist editor camera, selection and panel preferences as user-local workspace state rather than changing the authored level or triggering a full compile just for view changes.

### 15.6 Integrated playtesting and feedback

Switch rapidly between editor and game. Start from normal spawn or editor camera position/orientation (validate a collision-safe point or relocate with an explicit warning). Use temporary runtime state; playtesting must not silently modify authored defaults. Return to editor at the prior location or current playtest location by choice.

Debug options: restart encounter, disable enemies, give weapons, open doors, toggle invulnerability, jump to mission phase, complete/fail objectives or set test campaign variables. Debug modifications are separate from production savegames and normal play. Keep the existing renderer and physics, not a separate approximate playtest engine.

Show validation continuously for locally edited geometry and run full validation before compiling/testing. Include nonconvex/degenerate cells, mismatched portals, unintentional overlaps, disconnected regions, insufficient aperture for supported actors, entities intersecting collision geometry, missing assets, stale references, light overflows and mission dependencies. Legitimately disconnected dormant/destructible regions must be distinguished from accidental disconnections. Use severity levels (error/warning/info) and clickable issues that focus the responsible element in the correct editor. For progression, static reachability is an approximation; don't claim it proves all mission paths are playable.

### 15.7 Undo, preview and recovery

Implement a command/transaction system before complex geometry tools:
- Undo/redo for geometry, material, entity, portal, volume and mission changes; preserve stable refs and shared vertices. Multi-element operations are one transaction.
- Non-destructive generator previews whose temporary geometry is not committed to the authoring graph or compiled cache until accepted.
- Copy/paste across levels, duplicate/mirror with deterministic ID remapping and external-reference warnings.
- Autosave/recovery with clear distinction between recoverable draft and deliberately saved authoring file. Undo history/editor preferences are not part of the compiled runtime.
- Dirty state, explicit save and optional playtest compile; reuse incremental/dirty preview updates rather than rebaking the whole world for every drag operation.

### 15.8 Practical editor priority

| Tool/workflow | Initial priority |
|---|---|
| Free-flight camera, selection, transforms, undo/redo | Essential |
| World/local-axis snapping, basic segment creation/extrusion/portal matching | Essential |
| Validation, save/load/import, rapid playtest | Essential |
| Material painting, automatic UV alignment | High |
| Parametric tunnel generator, bridge tool, room generators | High |
| Prefab library, repeat placement and surface detail tools | High |
| Orthographic/automap/portal-distance views | High |
| Connectivity graph and progression diagnostics | Medium to high |
| Spline tunnel editor, complex procedural art tools | Later as useful |

Make the first editor usable for building original playable levels rapidly. Each new high-level tool should generate the same validated underlying authored model and use the same compiler, rather than maintaining its own geometry format.

## 16. New level schema and compiler

The authored level should store designer intent and stable references, not internal GPU layout. Prefer a versioned JSON (or equivalent editable data model) with explicit coordinate conventions.

```text
assets/
  textures/
  materials/
  models/
levels/
  refinery.level.json   # authored source
  refinery.level.bin    # compiled, derived artifact
```

Authoring fields: formatVersion, stable level/vertex/segment/side/portal/entity/volume/event/group IDs, indexed vertices, polygon sides/layers/UVs, explicit portals and barriers, entities and transforms/components, events/actions, standalone lights, volumes, prefab instances, geometry modifiers, material overrides, groups, mission binding references and level settings. Validate topology, IDs, references, finite coordinates, winding, and compatible portals. See the expanded schema below.

### 16.1 Spatial model: generalized convex segments

Retain a graph of convex navigable cells. Do not replace it with unrestricted triangle soup; collision, AI, rendering culling, lighting assignment and acoustic/shockwave propagation all benefit from this structure. Decouple the authored representation from six sides and four vertices per side.

```ts
interface SegmentDefinition {
  id: Id;
  sides: SideDefinition[]; // arbitrary number in the format
  groupIds?: Id[];
  environment?: EnvironmentOverride;
}
interface SideDefinition {
  id: Id;
  vertexIds: Id[]; // ordered polygon boundary, at least 3
  layers: MaterialLayer[];
  modifiers?: GeometryModifier[];
}
```

A global level vertex registry lets adjacent sides share authored vertex references. Define coordinate handedness, scale, inward/outward winding convention and face planarity tolerances. Validate closed, convex, nondegenerate cells and shared portal coverage. Do not silently accept malformed geometry. For nonplanar sides, preserve explicitly defined triangulation where needed; distinguish the collision/portal boundary from decorative render tessellation.

**Design for arbitrary convex polyhedra now; initially enforce the current engine's six-sided cell constraints if necessary.** Generalized collision, plane tests, radius sweeps, spatial lookup, portal clipping and enumeration must be audited before enabling arbitrary polyhedra. The editor can default to creating hexahedra; later add bevels, triangular/pentagonal faces, hex/octagonal cross-sections and irregular convex rooms. Concave spaces are assemblies of convex cells. Do not assume that changing the file format alone enables arbitrary cells.

### 16.2 First-class portals and barriers

Represent a connection once rather than duplicating mutable link/door state on both sides. The two endpoint sides should have matching portal boundaries in world space, with explicit validation and stable references. External exits or nonadjacent special links require a distinct, documented endpoint type; they must not be mistaken for ordinary spatial adjacency.

```ts
interface PortalDefinition {
  id: Id;
  a: { segmentId: Id; sideId: Id };
  b: { segmentId: Id; sideId: Id };
  barrierEntityId?: Id;
  defaultState?: string;
  states: Record<string, PortalPermissions>;
}
interface PortalPermissions {
  actorTraversal: boolean;
  projectileTraversal: boolean;
  visibility: boolean;
  lightTransmission: number;     // 0 = blocked, 1 = fully transmitted
  soundTransmission: number;
  shockwaveTransmission: number;
  aiTraversal: boolean;
}
```

These are illustrative domain properties, not necessarily the exact wire representation. An ordinary open portal has unrestricted permissions; an ordinary closed opaque wall blocks its relevant channels. A transparent barrier may transmit visibility/light without allowing actors or projectiles. A grate, force field, airlock or player-only passage can define its own combination. Use consistent defaults for state transitions and validate AI access against physical actor traversal; AI policy cannot make a solid door physically passable.

Portals are shared state for collision, spatial visibility, light visibility (including transmission), AI, sound and optional shockwave propagation. Runtime caches subscribe to relevant changes rather than maintaining divergent open/closed flags. Do not interpret rendered material alpha as physical openness. Distinguish portal permissions from decorative occluders, and model partially open doors with a simple conservative transition policy initially. Directional restrictions, aperture clipping and spectral transmission are optional later.

### 16.3 Predefined destructible geometry and topology states

The intended gameplay uses authored blastable regions, not unrestricted destruction. Make this explicit rather than borrowing legacy flags.

- A destructible barrier/region is an entity or typed stateful component with health, optional damage modifiers by weapon category, destruction stages, debris/effects, material changes and referenced portal or geometry-state changes.
- Preauthor the intact and destroyed states; a solid plug can block an otherwise existing connection. If a region contains dormant navigable segments, activation enables a validated set of segment/portal IDs. Do not create arbitrary new cell topology at runtime in the MVP.
- Trigger state transitions in one authoritative gameplay operation. Apply visual, collision, navigation, light visibility and shockwave changes coherently, then emit one destruction event.
- Compiler prevalidates both states; where practical, precomputes dependencies for potential open paths. Local invalidation on state changes is acceptable. Avoid enumerating every combination of independent breakable walls.
- Destruction does not depend on a material name, texture index or an unexplained segment flag. Visual damage and particle intensity are separate from structural health. Persistent state/savegames should reference stable authored IDs.

### 16.4 Render geometry, collision and modifiers

Use structural segments as primary spatial/collision boundaries, with explicit optional geometry roles: render-only detail, collider-only barrier, render plus collider, portal boundary and query-only volume. Decorative meshes/decals are not automatically collision geometry. Simplified collision proxies for machinery are preferred over per-triangle collision unless necessary.

Preserve deterministic procedural deformation as an authored modifier pipeline. A modifier has a type, ordered parameters, deterministic seed, and declared target (render geometry only or collision geometry too). Potential types: subdivision, noise displacement, smoothing, bevel, tessellation and extrusion. The compiler builds detail from a simple control cage. The editor shows the original cage and compiled preview. Adjacent sides must remain watertight at relevant boundaries; do not visually warp portal openings or make collision disagree unexpectedly. Collision-changing modifiers require validation and a clear preview; topology-changing operations should generally edit the authored cells rather than silently create unsupported navigation topology.

### 16.5 Reusable prefabs

Support reusable asset or level-local definitions containing connected segments, material layers, decorative meshes, entities, lights, volumes and event bindings. Prefabs have named connection ports and optional exposed parameters. Insert, rotate and connect instances in 6DOF; linking, duplicate and detach-to-edit operations should be explicit.

Use stable instance-scoped identities when expanding IDs and remapping internal references. Validate connection geometry, coordinate transforms, permitted overrides and dangling external bindings. Prefer rigid transforms initially; arbitrary nonuniform scaling can invalidate collision, volumes and lighting. A linked instance incorporates future prefab edits and invalidates the compilation cache; detached instances become ordinary level-owned elements. Compile/flatten prefabs into standard runtime geometry and entities so there is no per-frame prefab traversal. Start with copy/paste groups or a small reusable-template workflow; nested prefab features can wait.

### 16.6 Component-based level entities

Separate object identity and transform from behaviors. A component-based authoring schema does not require rewriting the runtime as an ECS. A loader can adapt supported components into present runtime classes.

```ts
interface EntityDefinition {
  id: Id;
  transform: Transform;
  templateId?: AssetRef;
  components: Record<string, unknown>; // validate through typed component schemas
  groupIds?: Id[];
}
```

Potential components: model/render, collision, health, robot/controller, pickup, door/barrier, light emitter, heat/distortion emitter, particle emitter, sound emitter, destructible, recharge and objective. Components use versioned schemas with defaults and compatibility validation, rather than unconstrained JSON interpreted as executable behavior. Do not require all components for the editor MVP. Runtime state is separate from authored defaults.

### 16.7 Declarative events and actions

Build triggers as a typed event/condition/action system. Events can reference an entity, volume, segment, group or level. Start with a short registry of existing gameplay operations and extend it deliberately.

```ts
interface EventBinding {
  id: Id;
  event: EventDescriptor;
  conditions?: ConditionDescriptor[];
  actions: ActionDescriptor[];
  repeat?: 'once' | 'always';
  cooldown?: number;
}
```

Events: switch activated, entity destroyed, segment/volume entered or exited, item acquired, timer elapsed, group defeat, objective complete. Actions: set door/portal state, toggle or animate light group, start timer, activate an existing entity/volume, enable or disable a region, play audio/effects. Delays, repeat limits and deterministic ordering are useful basic parameters. Validate target types and references, detect obvious event cycles and cap dispatch per tick. Event state (once flags/timers) is runtime/savegame data. Custom scripting is optional later; do not execute arbitrary scripts embedded in imported levels.

Example: destroying a reactor starts an escape timer, opens designated doors, changes an emergency lighting group, and activates steam emitters — one event binding with several independently typed actions rather than a special hardcoded reactor-level flag.

### 16.8 Environmental volumes and gameplay

The shared volume definition can host distinct visual and gameplay components. Visual heat distortion can be GPU-only; gameplay damage/force uses CPU spatial containment and a coarse scalar/vector field. Neither requires GPU readback.

Allow bounded convex regions, spheres and simple boxes/prisms as supported. Examples: heat with optional damage, illuminated steam with optional directional force, coolant with movement modifiers, recharge/repair zones, gravity or wind fields, hazardous gas. Do not default visual effects to gameplay effects. Provide explicit enter/exit, overlap/priority and stacking behavior; apply rates using elapsed simulation time rather than frame count. Existing segment-wide effects may be expressed as volumes covering the segment. Keep implementation of novel mechanics optional.

### 16.9 Logical areas and groups; stable IDs

Named groups and areas organize editing and gameplay independently of spatial cells. Groups can include segments/entities/portals/volumes and support overlapping membership; examples are an emergency lighting circuit, enemy encounter, maintenance district and automap label. Use typed groups or explicit action target types to avoid ambiguity. Optional area audio/reverb or runtime culling/streaming can consume them later; no streaming requirement now.

Use stable IDs for all authored records, including vertices and individual sides, not array offsets. Copy/paste and prefab expansion remap internal references; deletion checks dependent references. The compiler resolves IDs into dense integer tables and keeps a debug mapping in compiled output. Savegame state references stable authored IDs or a version-validated mapping, never stale compiler indices. Keep authored JSON diff-friendly and versioned; schema migrations are explicit.

### 16.10 Priorities for the new editor

| Capability | Priority / scope |
|---|---|
| Stable IDs, versioned schema, source/compiled separation | Essential immediately |
| First-class portals with explicit permissions | Essential schema; implement current behaviors first |
| General convex cells | Express in schema now; six-sided runtime until audited |
| Destructible barriers and preauthored topology states | High; implement when gameplay needs it |
| Declarative events/actions and component entities | High; minimal existing behavior registry first |
| Prefabs, deterministic modifiers and environmental volumes | High; begin with simple tools |
| Independent collision roles/proxies and logical groups | Medium; express early, expand tools incrementally |

The major design rule: segments describe space, portals describe connectivity, materials describe surface behavior, and entities/volumes/events describe gameplay. Compiler output is implementation data, not the authoritative level format.

### 16.11 Missions, quests, narrative and campaign state

The story designer (the owner's brother) wants questing and goal-attainment triggers. Treat objectives as first-class gameplay data, not as a special wall/segment flag or a collection of unrelated triggers. The Mission Designer is a view/editor of the runtime domain model, not a separate implementation of mission logic.

**Separate event, objective and action:** an event is an observed fact (generator destroyed); an objective evaluates a desired outcome (all required generators destroyed); an action changes game state in response (disable a barrier). A single event can update multiple objectives, narrative cues and independent environmental bindings. Reuse the typed event/condition/action infrastructure in §16.7; do not build a parallel quest-only trigger mechanism.

#### Authoring and runtime contracts

Illustrative definitions (names/types must be adapted to the actual repository):

```ts
type ObjectiveState = 'inactive' | 'active' | 'completed' | 'failed';
interface ObjectiveDefinition {
  id: Id;
  titleTextId: Id;
  descriptionTextId?: Id;
  optional?: boolean;
  initiallyHidden?: boolean;
  prerequisites?: ObjectiveCondition;
  activation?: ConditionDescriptor;
  completion: ConditionDescriptor;
  failure?: ConditionDescriptor;
  progress?: ProgressDefinition;
  onActivate?: ActionDescriptor[];
  onComplete?: ActionDescriptor[];
  onFail?: ActionDescriptor[];
}
interface MissionDefinition {
  id: Id;
  levelIds: Id[];
  objectives: ObjectiveDefinition[];
  completion: ConditionDescriptor;
  failure?: ConditionDescriptor;
  startActions?: ActionDescriptor[];
  endActions?: ActionDescriptor[];
}
```

Use AND/OR (all/any) condition groups for prerequisites, completion and optional parallel objectives. A hidden objective is a presentation property, distinct from activation and completion state. Support required and optional objectives, branching or alternative outcomes when needed, failure, and explicit mission completion rules. Optional objectives should not implicitly prevent mission completion; a mission definition may explicitly make them relevant to a particular outcome.

Reusable predicates/objective templates:
- Destroy specific entity or N members of an entity group.
- Collect required items or quantities; decide whether the goal counts ever acquired or currently held.
- Explore/visit specified segments, areas or volumes; track distinct visits where appropriate.
- Activate machinery/switches, access terminals or discover information.
- Survive a duration; protect a target or maintain a condition.
- Escort target to a validated destination; deliver an item to a destination.
- Escape/reach extraction region.
- Composite all/any conditions and typed campaign variable comparisons.

Prefer event-driven evaluation and indexing by dependency, with state snapshots at activation/load and explicit timer updates, rather than polling every objective every frame. Define whether counters include qualifying events before activation; use persisted game facts for completed-in-advance tasks when desired. Deduplicate event IDs/target IDs where appropriate to avoid double progress. Define deterministic precedence if completion and failure become true in one tick. Actions fire once per transition unless explicitly repeatable. Prevent reentrant cycles with a bounded dispatch queue and validate obvious circular prerequisites. Keep progress/counts, timers, completed IDs and event/once state separate from authored definitions.

MVP objective types should map to existing supported gameplay events (destroy, collect, visit, activate, escape and all/any); escort, protect, persistent branching and custom scripting can be implemented as real gameplay requirements arise. Do not introduce unimplemented mechanics merely by exposing an editor option.

#### Mission Designer workspace

- Visual objective graph with nodes for objectives/mission phases, prerequisite/dependency links, parallel branches, optional/hidden objectives and outcome nodes. Distinguish AND from OR explicitly. A graph link is backed by typed conditions rather than implicit execution order inferred from screen placement.
- A form/inspector for objective title/description, visibility, prerequisites, activation/completion/failure criteria, target references, progress, required/optional status and actions. A list or outline view is a good first UI before the visual graph.
- Reusable objective templates and condition/action pickers with type-checked fields and meaningful defaults. Provide no-code authoring; do not require the story designer to hand-write JavaScript or raw JSON.
- Level/entity/group/area target browser with stable IDs, human-readable names and a focus-in-level action. Allow defining a named binding or unresolved placeholder while a level is being designed; mark it unresolved until the level designer connects a valid target. Compilation/playtest validation must catch unresolved required bindings rather than silently guessing.
- Preview player-facing objective list, progress counters, briefings and dialogue; make required/optional/hidden/failure behavior understandable to the designer.
- Mission debug panel: current states, counts, timers, campaign values, why activation/completion is blocked, last matching events and fired actions. In isolated playtest state allow simulated events, completing/failing a goal, jumping to a mission phase, setting variables and resetting to a chosen test checkpoint. Use a resettable sandbox; don't mutate production or source files.
- Cross-editor references and validation for missing targets, incompatible object types, unreachable goals, circular prerequisites, contradictory conditions where detectable, deadlocks and possible branches without terminal outcomes. Connectivity graph can overlay locked-door/key/objective relationships, but full gameplay solvability cannot generally be proven by static checks.

Example flow for an original mission: enter a facility; restore two auxiliary generators AND access a research terminal (either order); open the containment chamber on completion; disable the machinery; start an evacuation timer; reach extraction. A separately optional information-recovery goal can affect debriefing without blocking extraction.

#### Narrative assets and collaboration

Store narrative content and objective definitions separately from geometry whenever practical. Use stable text/audio references for mission briefs, radio communications, dialogue, audio logs, on-screen messages, objective updates, story reveals and debriefs. Event bindings can show messages or play audio, including when entering an area or reaching an objective state. Provide sequencing/priority rules for overlapping narrative cues; gameplay state should not depend on playback actually finishing unless an explicit mechanic demands it.

Suggested separation:
```text
levels/refinery.level.json
missions/investigation.mission.json
campaigns/main.campaign.json
narrative/mission-text.json
```

The level designer owns geometry, named target bindings/groups and level-specific entities. The story designer owns objective graphs, mission sequences and narrative text/audio references. Share stable identifiers and validate cross-file dependencies; avoid array-offset references and unnecessary merge conflicts. No particular story or actual campaign progression has been specified yet; the example above is an illustration, not a requirement.

#### Campaign-first persistent world (core requirement, not a later extension)

The project owner clarified that the gameplay direction combines the substantial quest/world state of Zelda with Metroid-style acquisition-gated exploration and backtracking, in an original 6DOF world. The architecture must not assume a sequence of self-contained levels. Many missions originate in one level, require revisiting several previously explored levels, and end elsewhere. Entire regions can be inaccessible until the player acquires a tool or weapon in a different level and returns to remove an authored blastable barrier.

**The campaign is the authoritative holder of durable gameplay state.** A mission is a campaign-level objective graph, potentially spanning any number of levels; it does not belong to the currently loaded level. A level is primarily a spatial/content definition and a loading unit. Level-scoped persistent facts are namespaces *within the campaign state*, not independent savegames. Keep temporary simulation and rendering state local to the active level.

Illustrative ownership:
```ts
interface CampaignSave {
  version: number;
  campaignId: Id;
  campaignRevision: string;
  player: {
    currentLevelId: Id;
    checkpointId?: Id;
    inventory: InventoryState;
    capabilities: Id[];
    upgrades: UpgradeState;
    // Other durable player stats as required.
  };
  variables: Record<Id, TypedValue>;
  missions: Record<Id, MissionProgress>;
  levels: Record<Id, LevelWorldChanges>;
}
interface LevelWorldChanges {
  entityChanges: Record<Id, PersistentEntityDelta>;
  portalChanges: Record<Id, PersistentPortalDelta>;
  groupChanges?: Record<Id, TypedValue>;
  visitedIds?: Id[];
  // Persistent event latches, pickups, destroyed barriers, etc.
}
```

The exact schema is illustrative. Scope names/IDs to avoid collisions and use a globally addressable reference such as { levelId, entityId } for cross-level targets (similarly for portals, volumes, groups and checkpoints). Mission IDs and campaign capability IDs are campaign-wide. Never persist runtime array indices, object pointers, GPU tables or duplicated copies of full level files. Store typed meaningful deltas from compiled authored defaults, plus progression state; keep the authoritative state in a campaign service/store that survives level unloading. Do not duplicate an inventory flag and a capability flag if one can reliably derive from the other.

Persistence rules must be explicit per entity or behavior. For example:
- A unique tool, mission-critical pickup, opened permanent shortcut, destroyed blastable barrier or activated one-time switch ordinarily remains acquired/open/destroyed across revisits and save/load.
- Ordinary enemies, expendable pickups, temporary effects and encounters may reset on revisit where authored policy permits. Whether a particular enemy or pickup respawns is a gameplay decision, not an accidental side-effect of unloading a level.
- Live particles, projectiles, transient lights and local simulation timers ordinarily need not persist. Mission timers must declare whether they use campaign elapsed play time, active-level time or pause rules. Do not silently advance them while the game is closed.
- Save and restore durable objective progress, event-once latches, player upgrades and cross-level world changes; restoring state must not replay completion actions as fresh events.
- Keep compact but expressive state, using semantically named flags/counters and derived facts instead of arbitrary massive per-object snapshots. Aim for simple Metroid-like state where sufficient, while retaining typed quest and narrative data for richer scenarios.

The initial implementation must support cross-level quests, revisits, inventory/capability persistence and permanent world changes even if the visual mission graph and more elaborate branching are deferred.

#### World graph, cross-level travel and capability gates

Add a campaign world/level graph above the existing intra-level segment/portal graph. Nodes reference levels or named arrival/departure regions; directed or bidirectional edges reference explicit transition endpoints and optional conditions. Do not confuse cross-level transitions with adjacent convex-cell portals used for renderer and collision calculations. Each target endpoint has a safe spawn transform and stable ID. Validate reciprocal links where intended, destination references and clearance.

Model capability gates declaratively. A barrier can declare a required capability, specific supported tool/weapon or damage category, with the physical destruction/state transition defined separately. Distinguish having permission to attempt a barrier from actually destroying it; acquiring a tool does not automatically open every related barrier unless authored as a deliberate action. Once destroyed, persist that barrier's changed state in the campaign, and rehydrate its portal/collision/render/light visibility state before play resumes on later visits.

Example (original illustrative scenario):
1. In Level A, the player encounters a reinforced rock plug obstructing a whole region. Standard weapons are ineffective.
2. In Level B, the player acquires a tunneling tool that grants a durable capability.
3. The player returns to A and uses the tool to destroy the plug; the preauthored region and portals become accessible.
4. Loading A again preserves the opened route, and a mission received in B may now be completed in A or require an additional visit to C.

Support multiple missions being active concurrently, with objectives evaluated against durable campaign facts and events from any loaded level. The active level is context, not the scope boundary. Conditions may read persistent state even when the referenced level is unloaded. Actions targeting unloaded levels must update supported durable state via qualified references (e.g. unlock a future portal); visual/audio-only effects require an active-level context or an explicit deferred cue policy. Never instantiate the entire world just to update a quest flag. When a level loads, apply persistent deltas to compiled defaults before enabling collision, visibility and static/dynamic light caches. Route cross-level state mutations through the same event/action service and preserve deterministic ordering.

#### Diegetic transport and level loading boundaries (core campaign infrastructure)

The project owner intends to partition the campaign into loadable levels separated by believable in-world transportation mechanisms, especially a hyperloop and elevators. Use these as deliberate loading boundaries, rather than attempting seamless world streaming initially. A transport may connect distant facilities, different depths of a complex or nearby sectors. Airlocks, enclosed transit corridors or shuttles may use the same mechanism. A level is still a loadable spatial unit, not a quest or save-state boundary.

**Distinguish three concepts:**
- An intra-level portal connects adjacent cells and participates in ordinary collision, rendering, lighting and other spatial systems.
- A transport endpoint is an authored location/boarding or arrival point inside a level.
- A campaign transport route is a logical directed world-graph edge connecting two qualified endpoints. Its own permissions and state determine whether travel is available. Bidirectional transit is best represented as two validated directions or a route explicitly generating both edges; physical segment algorithms never follow these unloaded-world links.

A lightweight reusable transit scene (elevator cabin, hyperloop interior, etc.) can cover the actual asynchronous load. It is not a separate campaign mission or a normal navigable level, and may reuse globally loaded UI, cockpit and essential shared assets. Represent it as an engine-managed transition state with a small render/audio environment. Initially use one active gameplay level and do not require both full levels resident at once. Preloading destination bytes or selected resources in the background is optional and budgeted; it is not seamless streaming.

Illustrative authored contracts:
```ts
interface TransportEndpoint {
  id: Id;                   // stable within level
  levelId: Id;
  entityId?: Id;            // boarding mechanism, control or doorway
  boardingVolumeId?: Id;
  arrivalTransform: Transform; // safe ship position and orientation
}
interface TransportRoute {
  id: Id;                   // campaign-wide identifier
  kind: 'hyperloop' | 'elevator' | 'airlock' | 'shuttle' | 'corridor';
  from: { levelId: Id; endpointId: Id };
  to: { levelId: Id; endpointId: Id };
  availability?: ConditionDescriptor; // capabilities, mission/campaign facts
  travelPresentationId?: AssetRef;   // reusable scene/animation/audio profile
  minimumTravelTime?: number;        // seconds, optional artistic pacing
  narrativeCueIds?: Id[];
}
```

A transport station may offer multiple available destination routes. Routes can be unlocked by quest events or capabilities, discovered as shortcuts, and optionally serve as fast travel among already discovered areas. Persist durable route discovery/unlock state in the campaign; do not maintain independent progress records inside each level. Reuse existing entity/volume and event-action authoring for boarding/access mechanisms and trigger arrival/departure narrative events.

#### Transport runtime and asynchronous loading

Use a transport coordinator/state machine (e.g. idle, boarding, in transit/loading, ready, arriving, failed). Actor controls, simulation pause, transition visuals and input restrictions are explicit per presentation profile. Avoid allowing the player to fly through an unloaded destination opening. A simple enclosed cabin with a door that cannot open until the destination is ready is sufficient.

Suggested lifecycle:
1. Resolve the selected route and validate its current campaign conditions and destination endpoint. Optionally prefetch compiled level bytes when the player approaches a station or chooses a destination; cap speculative work and cancel stale requests.
2. Board/close the departure boundary, disable normal departure/duplicate travel requests and transfer the player into the lightweight transit presentation. Commit source-level persistent deltas into the campaign store; capture a recoverable departure checkpoint or transition record before discarding source runtime data.
3. Release source gameplay resources where safe; keep shared/transport assets and required campaign data resident. Load the destination's compatible compiled artifact or compile only if the development workflow provides source and permits it. Production normally serves compiled artifacts.
4. Decode and instantiate destination geometry, collision, entities and assets; apply campaign deltas, including destroyed barriers and acquired unique items, and initialize portal/visibility/light memberships for the restored state. Upload GPU buffers/textures and warm relevant shader programs where practical. Do expensive CPU work asynchronously/off-thread where suitable; GPU setup may still occur on the main thread, so budget/stagger it if needed.
5. Await actual readiness, not merely successful network download. Play a believable travel animation/audio or narrative cue meanwhile; use optional minimum presentation time only where it serves gameplay. Never open an arrival door into an incomplete world. If load is slow, extend transit gracefully with progress/status feedback; repeated visits should not impose unnecessarily long rides solely to hide a load that has already completed.
6. Commit arrival exactly once: update the campaign location, spawn safely at the named destination transform, restore controls and activate normal simulation. Emit typed arrival/exit events once; apply any authored narrative/objective effects through the shared mission service. Dispose transit-only resources when safe.

Handle failure explicitly: remain in a safe transit state with retry or a recoverable return to the departure checkpoint, not a black screen or a save pointing to a partially initialized level. Use cancellation/reentrancy guards when changing routes or restarting playtest. Define save/load behavior during transit: simplest MVP disables manual saves during the short transition and preserves an atomic last-valid checkpoint, or serializes a validated in-transit record with a deterministic recovery policy. Campaign mission timers follow their declared timebase; loading delays must not accidentally consume critical timed objectives unless intended.

**Performance scope:** prioritize bounded peak memory and avoiding frame hitches over invisible full-world streaming. Share cached assets across consecutive levels, release only unreferenced resources, measure fetch/decode/compile/upload/warmup phases, and profile transport both on a cold load and revisits. A small overlap or byte-only prefetch is acceptable, but loading should not require two fully rendered worlds in memory. Transport duration is an artistic parameter, not a guarantee of load completion.

#### Level and Campaign Designer integration

Level Designer: place transport stations, elevators, boarding volumes, switches and distinct safe arrival points; configure local visual geometry, door/boarding behavior and stable endpoint identifiers. Select an endpoint in the 3D viewport to inspect inbound/outbound campaign routes. Local geometry stays reusable; destination routing is campaign data.

Campaign Designer: display transport routes as directed edges between level nodes, differentiated by mode, discovery/availability and prerequisites. Select a route to configure origin/destination, travel presentation, minimum duration (if any), capability/mission conditions, bidirectional return link, narrative cues and optional destination menu. Support previewing either endpoint in the Level Designer and jumping directly to a test arrival. Allow the story designer to attach route-unlock actions or dialogue without editing station geometry. Validate endpoint references, safe arrival transforms, route direction/return links, unlock conditions, missing assets and unreachable required objectives. Distinguish intentionally one-way journeys from unintended dead ends.

Runtime debugging: show transition phase, destination, prefetch status, load timings, cancellation/retry and resource counts; allow testing a deliberately slow/failed load, revisits and cross-level mission triggers. No travel design requires a continuous physical tunnel to be authored between separate level files.

#### Campaign Designer and progression diagnostics

Extend Mission Designer with a campaign/world navigation view, not just a single-level quest tree:
- Level nodes and explicit transport route edges (hyperloops, elevators and other transit mechanisms), including return routes, shortcuts and capability gates. Show route discovery/availability and connect to the transport inspector described above.
- Campaign-wide objective dependency graph; cross-level target picker and explicit level-qualified references.
- Capability registry and acquisition locations, gate requirements and links to the authored barriers/regions they unlock.
- A quest inventory showing active, optional, completed and failed missions independent of the currently loaded level. Preview what the player sees without exposing undiscovered regions unless intended.
- Test starting with a chosen campaign snapshot, simulate acquisition of a tool, revisit a prior level and inspect persistent changes. Allow a resettable, isolated test campaign spanning several levels.
- Reachability diagnostics: identify missing capability sources, self-gating acquisitions (a required tool available only behind its own gate), missing return paths, unreachable mandatory objectives and progression cycles where detectible. Account for permissions, directed edges, persistent acquisition and authored state changes; distinguish possible reachability from guaranteed solvability when conditional events or combat are involved. Start with conservative graph checks, not a general game solver.

The story designer should be able to author a mission across levels without editing their geometry, and the level designer should be able to designate a capability gate and named target without embedding story logic in the segment data.

#### Compilation and saves

Compile/validate mission and campaign definitions against level target manifests (including transition endpoints and gates) and asset registry. Separate mission/narrative output or dependency stages where practical; a change in dialogue or a quest predicate should not necessitate rebaking level geometry or lighting. Compiled levels describe all supported potential authored regions and their default/alternate states; the current campaign save selects their active state. Do not include one player's acquired tools, destruction states or mission completion in the static compiled-level hash. Use versioned save data and a migration/compatibility policy for removed or changed stable IDs. The runtime consumes validated authored definitions and a separate campaign save; arbitrary executable scripts are not required.

Compiler responsibilities:
- Validate and normalize source.
- Resolve asset dependencies and material defaults.
- Expand prefab instances and remap references before geometry, collision and lighting compilation. Validate the expanded topology and resolve stable IDs.
- Produce consolidated vertex/index buffers with side/segment IDs, tangent bases if needed, material refs and UVs.
- Compile reusable material composites/atlas or arrays, retain dynamic layers.
- Generate static lights/heat volumes, build static visibility and conservative moving-light neighborhoods.
- Bake optional indirect RGB vertex values and object samples.
- Generate collision/spatial/portal structures, including separate render/collision geometry roles and alternate barrier/region state dependencies.
- Compile typed component data and event/group target bindings into dense runtime indices; emit a stable-ID debug mapping. Generate stable named target manifests (including transport/transition endpoints, capability gates and groups) for Mission/Campaign Designer references; validate objective predicates, cross-level action targets and narrative references. Mission assets may compile independently of geometry.
- Apply deterministic render geometry modifiers; validate collision-affecting operations and supported cell topology.
- Write deterministic, versioned runtime file or manifest with offsets/blobs; keep authoring data unchanged.
- Include a compiler diagnostics summary with warnings and counts. GPU handles are created after loading, not serialized.

### Cache invalidation
Use a content/dependency hash, not just the authoring level hash. Include normalized or exact source bytes (choose/document one), transitive compilation-relevant material/texture/model/prefab content and any mission/event references actually compiled into that artifact, compiler version/settings and runtime binary schema version. Exclude irrelevant assets. Use canonical serialization or stable dependency ordering. Preserve a manifest to explain cache misses.

```ts
const key = hash({
  levelContentHash,
  dependencyHashes: sortedDependencyHashes,
  compilerVersion,
  compiledFormatVersion,
  compilerSettings
});
```

Save compiled output separately and reuse when compatible and hash matches. Recompile when source/dependencies change, compiled format differs, or the file is missing/corrupt. Write atomically where possible; validate bounds and versions before trusting binary input. Browser workflow may use IndexedDB cache and explicit editor export of compiled files; do not assume browser can silently write arbitrary local files. Production distribution may ship compiled files without authoring sources.

Start with one cache key per compiled artifact and a monolithic level compilation pipeline, optionally off the main thread if lengthy. Never invalidate static compiled level data merely because campaign save state changes. Introduce stage-specific caching only when necessary (e.g. moving an entity should not needlessly rebake static lighting, and changing narrative text should not require rebaking geometry or lighting).

## 17. RDL import/converter — temporary development bridge

Provide an import command or editor action to convert an existing, lawfully supplied RDL test level into the new authored format, then run the normal compiler. Use the project's existing parser instead of inventing a second parser. Inspect its actual supported variants and field meanings. Do not fetch or bundle game levels/assets; test on the developer's locally authorized inputs and original synthetic fixtures. The new format and editor must not depend on RDL at runtime.

Import mapping:
| Legacy parsed input | New authoring model |
|---|---|
| Vertices/segments/sides | Explicit indexed geometry, deterministic stable IDs and polygon sides; imported cells retain their supported six-sided topology |
| Primary texture index | Base material ID via asset mapping |
| Secondary texture index/orientation | Overlay material ID with equivalent UV transform |
| UV coordinates | Layer UVs with documented coordinate conversion |
| Neighbor links and exit markers | One canonical portal per reciprocal link; separate external exit markers; validate endpoints |
| Wall/door state and flags | Portal permissions, barrier entities, initial states and collision; map only verified meanings |
| Destroyable walls/recognized blastable metadata | Destructible barrier + preauthored alternate state, if semantics known |
| Triggers and target side lists | Typed event/action bindings referenced by stable entity/portal IDs; preserve supported repeat/one-shot behavior |
| Object positions/orientations and recognized types | Entity transforms, templates and components via explicit mapping; unknowns warn |
| Recognized special segment effects | Explicit gameplay volumes or entities with equivalent initial behavior |
| Structural geometry vs decorative detail | Preserve structural collision; optional supported render-only geometry |
| Legacy procedural deformation settings, where supplied by existing asset/project metadata | Deterministic render modifier; do not invent settings absent from inputs |
| Legacy per-vertex illumination | Optional import-only fallback/reference channel |
| Existing texture lighting metadata | Seed material emission defaults, not mandatory runtime semantics |

### Converter behavior for expanded schema

The converter emits the same authoring objects used by new levels, not a parallel legacy scene model. It is a one-way importer isolated from the runtime. Implement a field-by-field translation registry against the actual parser and current engine semantics; use original synthetic test levels for automated tests.

1. Allocate deterministic imported IDs for vertices, segments, sides, objects, walls/portals and triggers before resolving references. Preserve existing index-to-ID mapping for diagnostics; source indices are not runtime IDs.
2. Retain supported legacy cell topology and ordered side vertices, shared coordinates and triangulation. Do not attempt to infer bevels, arbitrary convex shapes, concave reconstruction or new modifiers. Validate reciprocal neighbor links and openings; flag mismatches rather than silently connecting incorrect sides.
3. Normalize each paired connection into one portal. Derive the barrier/entity from both endpoints as appropriate; map recognized door, wall, grate, illusion/visibility, projectile and collision behavior according to the current engine implementation. Unknown semantics become an explicit unsupported import warning or error, not guessed permissions. Door state affects light/shockwave caches; default unsupported optional transmission channels conservatively and report those approximations.
4. Translate recognized breakable barriers into an intact/destroyed state transition referencing existing endpoints. Do not infer new blastable regions from textures or repurpose unused flags on import. Recognized legacy blastable project data can be migrated explicitly if the parser already exposes it.
5. Import supported object types into templates/components and translate known triggers into event/action bindings after resolving their targets. Preserve orientation, initial state, one-shot/repeat/timing and exit/objective semantics where verified. If an operation cannot be represented, disable it with a diagnostic or fail strict import; never execute embedded content. Provide a compatibility adapter for existing supported gameplay operations only where needed.
6. Import special segment behaviors into segment-sized volumes or explicit entities only where an equivalent exists (e.g. a supported recharge zone). New visual heat/lighting can be derived from material metadata independently. Do not introduce damage/force merely because a texture is emissive or hot-looking.
7. Since legacy inputs do not encode the new authoring abstractions, use an empty prefab-instance list, empty groups unless explicit metadata exists, no novel events or gameplay volumes, and identity/no-op modifiers unless known. Add a simple import-origin tag for traceability if useful. Designers can create prefabs/groups or author new effects after conversion. No automatic guesswork is necessary.
8. Report every significant approximation or unmapped field with source index/field, generated ID when available, severity and recommended remediation. Offer strict validation for topology/collision-critical data and a preview mode with explicitly disabled unsupported content. Compile through the same new-format path and expose original vs new appearance/behavior toggles where practical.

Map other supported parsed fields conservatively; preserve source metadata for debugging if useful, produce a warning report for unmapped or unsupported fields. Do not claim full gameplay conversion unless verified. Do not silently drop portal connectivity, flip orientation, or infer unsupported behavior. Preserve original input files.

### Editor and mission defaults for imported levels

Imported cells are ordinary editable geometry: all selection, extrusion, bridge, snapping, UV and validation tools work on them. The importer does not infer parametric tunnel paths, generator parameters, reusable prefab definitions or historical edit/undo state from finished geometry. Set neutral/default workspace state; imported sides remain editable with the same tools as newly authored sides. Optional reconstruction of generators/prefabs is a deliberate later designer operation, not automatic conversion.

Translate actual supported legacy triggers, exit and objective-related behavior into the shared event/action mechanism where their semantics are verified. If a known level-completion rule can be represented as an explicit objective or mission completion predicate without changing behavior, optionally generate a minimal import-only mission definition referencing the converted IDs; otherwise retain an explicit compatibility binding and report it. Do not fabricate narrative, dialogue, quest branches, campaign facts or new mission requirements from geometry or texture names. Leave mission/narrative assets empty or use a clearly marked optional test wrapper, with no impact on imported gameplay. Story designer can subsequently author original missions and bind them to converted or newly designed level targets. Imported levels can be registered in a temporary test campaign with manually authored transport routes/transition endpoints, a generic transit presentation and neutral capability/world state; do not infer cross-level travel graphs, acquisition gates or story dependencies absent from the imported data. Preserve prior-level destruction/pickup state in the campaign only according to explicitly mapped or configured persistence policies.

Converter should support repeated deterministic imports, material mapping overrides, validation and compilation. For imported levels provide lighting toggles: legacy baked, direct-only, hybrid residual or configured ambient. New levels default to generated lighting. RDL is not an export target unless explicitly requested.

# D. Implementation plan and acceptance tests

## 18. Execution order

The owner intends to implement the new level editor imminently. Do not postpone the data model/editor foundation until after all renderer changes.

**Phase 0 — Inspect and establish baseline.**
- Locate renderer/material setup, existing light uniforms and cap, geometry consolidation, segment tracking, volumetric implementation, render targets and depth, RDL parser, texture loader, emissive/roughness semantics, existing tests.
- Document actual integration points and limitations. Record CPU frame time, GPU time where supported, draw calls and visual baseline on a representative test scene.
- Confirm WebGL backend and shader version, target capabilities and existing postprocess order. Do not assume all illustrative APIs are already present.

**Phase 1 — Shared data model, authoring/editor foundation and import.**
- Versioned global material registry, side layers, explicit lights/volumes, new level schema and validator. Define arbitrary polygon-side/cell representation but enforce supported six-sided runtime subset initially. Stable IDs, first-class portals/permission defaults, component schemas and declarative event bindings are foundational.
- Minimal editor geometry/portal/material editing and authoring save/load; material inspector; reuse existing renderer. Build selection/transforms, snapping, transaction-based undo/redo, extrusion, topology validation and fast playtest early; then prioritize parametric tunnel, bridge and room tools plus UV painting. Add explicit collision roles, groups, modifier metadata and prefab/destructible state schema where useful, without requiring every advanced tool on day one.
- Converter using existing parser and normal compiler path; original synthetic fixtures for regression tests. Verify deterministic ID and portal mapping, recognized components/events and conservative defaults for unsupported new features.
- Compiled-level file/cache framework, even if initial compilation stages are shallow. Establish stable level-qualified mission target bindings, cross-level transition endpoints, campaign-owned durable state and separate mission/narrative asset locations so the story designer can work independently. Build a minimal two/three-level persistent campaign test early, not after all editor polish, connected by explicit transport endpoints and a simple asynchronous transit coordinator. Start with a reusable cabin/loading presentation and route availability; add destination menus, richer art and narrative cues later.

**Phase 2 — Distortion MVP (can progress independently once shared interfaces exist).**
- Color/depth integration and vector compositor, bypass toggle.
- World-space heat prism, coherent turbulence, camera-inside/depth-clipped behavior.
- Reuse volume infrastructure as feasible; add procedural explosion shell. Optional later portal propagation, cloak/forcefield/projectile sources.
- Profile half resolution and tune visual strength.

**Phase 3 — Segment-local lighting.**
- Introduce stable light table and per-segment index/count data, flat segment attributes across batched walls.
- Connect existing transient lights first; compare legacy global lighting to segment-local lighting.
- Add auto-generated/static placed fixtures and compile portal visibility, moving light neighborhoods and portal invalidation.
- Add model shader consumers; preserve headlight initially; turn off legacy direct vertex lighting only once comparison works.

**Phase 4 — Integrated authoring/compile refinement.**
- Material light/heat overrides, editor previews and diagnostic overlays.
- Static layer composites when profitable; dynamic layers as needed.
- Ambient/indirect bake and model irradiance, if needed after direct-only evaluation; residual only for import fallback.
- Profile and trim. Consider unifying native headlight later, not mandatory.

**Phase 5 — Expanded level/gameplay authoring, incrementally.**
- Build working component/entity and event/action editing against existing gameplay; explicit destructible barrier and preauthored topology states, including dirty-cache updates. Implement the objective state machine and typed predicate/action registry before the visual Mission Designer; provide initial form/list authoring, progress UI and debug state. Story authoring can proceed in parallel with level construction after shared schemas exist.
- Implement simple reusable prefab templates, group selection/targeting, modifiers and collision proxies. Compile these to ordinary runtime data. Add procedural detailing/path repetition, robust prefab placement, portal-distance views and connectivity/mission graph tools incrementally.
- Implement gameplay volume behaviors independently of visual distortion as needed.
- Add narrative sequencing, parallel/optional/branching objectives and the campaign world/progression graph as gameplay needs grow. Cross-level mission evaluation, durable inventory/capabilities, revisit persistence and level transitions/save-load are foundational rather than optional late additions.
- Enable non-hexahedral convex segments only after collision/AI/portal/render traversal audits and regression tests. Keep scope separate from renderer overhaul; the format should support growth without requiring every feature at once.

## 19. Acceptance checklist

### Distortion
- Zero displacement/no emitters yields unchanged scene within expected sampling precision; pass bypass works.
- Heat haze remains anchored through all 6DOF orientations; crossing its volume boundary and flying inside do not cause abrupt artifacts.
- Opaque wall/robot in front of heat remains substantially undistorted; no obvious bleeding at depth edges; hidden emitters culled.
- Shockwave animation is stable with frame time, expands and fades, handles camera inside and offscreen origins; effects layer correctly with particle lighting/bloom/HUD.
- Multiple emitters accumulate correctly; resize/aspect ratio and target capability fallbacks function.
- No GPU readback or physics dependency for visual-only distortion.

### Lighting
- Simple test scene: a point light produces expected range, direction and intensity; front-facing and back-facing surfaces tested.
- Adjacent sealed segments within range are not lit through solid walls; open portal allows illumination. Around-corner test documents limitations of chosen coarse approximation.
- Opening/closing a door or destroying a wall updates affected lists; alternate path remains valid.
- Segment-local lights apply to walls, decals and models with consistent colors/normals. Consolidated draw-call counts stay approximately unchanged.
- Lights appear, move, cross portals and disappear without stale IDs, overflow corruption or shader recompilation due solely to light count.
- More than 48 total lights supported; over-budget segment selection stable, warnings visible, transient effects retain priority.
- Verify old global path vs new path on imported test scene. Test direct-only, indirect-only and hybrid; ensure no double-counted baked direct light.

### Authoring/compiler
- Round-trip authored level preserves topology, layer UVs, material references and overrides.
- Same source and dependency inputs reuse valid compiled file; changed referenced map/settings/schema cause cache miss; unrelated asset changes do not.
- Material fixture reused across sides generates correctly positioned lights; overlay masks and UV rotations/repeats respected.
- Compiler deterministic for identical inputs (except explicitly nonsemantic metadata); invalid/missing refs reported.
- Imported file loads via new runtime, with connectivity and expected primary/overlay appearance; conversion warnings are reviewable.
- Original test level can be built entirely in new editor without legacy baked values or RDL.
- Validate no accidental texture memory explosion from layer compilation.
- Stable IDs survive insertion, reordering and save/load; copy/paste/prefab expansion remaps internal references; deletion catches dangling targets. Compiler generates valid dense runtime mappings.
- General polygon/cell data round-trips; unsupported cell topology fails clearly until implemented. Valid imported six-sided cells preserve portals and collision.
- Explicit portal permissions distinguish transparent blocked barriers, open passage and closed opaque doors. State changes coherently update collision, visibility, AI, lighting and optional shockwave behavior.
- Destructible authored state opens only designated connections, updates affected caches and emits destruction event once; no double knockback or stale blocking geometry.
- Decoration without collision does not obstruct flight; collision proxies are visible in debug view. Modifiers are deterministic and preserve relevant boundaries or fail validation.
- Prefab reuse/rotation generates unique IDs and valid endpoints; linked definition change invalidates dependent compiled levels; detached instance is independent.
- Event binding is validated, predictable and bounded; one-shot/timers and group targeting work; runtime state remains distinct from authoring defaults.
- Visual and gameplay volume components operate independently; CPU containment works across portals and is independent of GPU sampling.
- Imported supported wall/door/object/trigger/special-segment behavior matches documented legacy behavior on test fixtures; unknown fields generate actionable warnings and critical topology errors fail closed. New features absent from the input use neutral defaults rather than fabricated gameplay.

### Editor workflow and mission acceptance

- Construct a valid original room/tunnel/junction layout using high-level tools without individual vertex editing. Curved/twisted tunnel and bridge previews either produce validated endpoint connections or explain invalid geometry; cancellation does not change the level.
- Local/side-axis snapping is correct after arbitrary 6DOF rotations; selection and transforms honor shared vertices, IDs, multi-select and hidden/isolation modes.
- Extrude/bridge/generate/mirror/copy operations are undoable transactions; redo restores geometry and references. Autosave/recovery restores the draft without corrupting saved files. Generator seed reproduces details.
- Paint/flood-fill/replace a material and align UVs across adjoining sides while preserving independent layer transforms and seam behavior.
- Repeated details and connected prefab placement respect local orientation, spacing, collision clearance and deterministic IDs.
- Clicking diagnostics focuses the correct selection. Graph and viewport select the same cell/portal; portal distance isolation affects editor visibility only.
- Start a playtest at editor camera or normal spawn; all debug state is isolated and returning to editing restores the chosen workspace location and source defaults.
- Author a mission using only templates/forms or the graph: two parallel prerequisites, a completion-triggered portal action, optional goal, progress counter, extraction and failure condition. Verify AND/OR, activation, hidden state and required/optional semantics.
- Repeat a game event and reload a completed goal; no double progress or duplicate completion action. Verify failure/completion precedence, timers and save/load behavior; test completing a qualifying action before objective activation.
- Carry a mission/campaign flag across a level transition and use it in a later condition/narrative event. Test simulation/reset of campaign state without mutating source assets.
- Original three-level integration test: receive a mission in A; encounter a capability-gated barrier in A; acquire required tool in B; revisit A and intentionally destroy the barrier; access newly opened region; finish an objective in C. Verify persistent inventory, mission progress, destruction/portal/collision/light visibility state, unique pickup nonrespawn, and independent authored respawn policy for ordinary entities.
- Unload A, mutate a supported persistent target in A via a qualified mission action from B, then reload A and apply that change before gameplay/render caches initialize. Save/restart midway and verify identical durable state without duplicate completion effects; compiled level hash remains unchanged by player progress.
- Validate campaign graph transition destinations, safe arrival transforms and capability source/gate dependencies (including an obvious self-gating acquisition). Test simultaneous missions spanning different levels, revisit routes and independent campaign test snapshots.
- Test a hyperloop/elevator route through a full source-commit, unload, destination-load/restore, arrival cycle. The destination does not become accessible before collision, visibility, gameplay and rendering resources are ready; persistent source changes survive return travel.
- Artificially delay/fail a destination load; the transit presentation remains safe, retry/recovery works, the campaign cannot save an invalid partially arrived state, and arrival/quest effects are not fired twice. Test rapid repeated boarding requests, playback with already-cached destination, route unlocking and one-way vs bidirectional travel.
- Validate missing/mismatched transport endpoints and expected return routes in the Campaign Designer. Both endpoint focus links work; story designer can edit route conditions or narrative independently of geometry.
- Profile cold and warm transport loads and peak memory; verify that a second full active gameplay level is not required and that unreferenced resources are reclaimed.
- Deleting a mission target produces an actionable missing-reference diagnostic; valid stable IDs continue to work after level edits/recompilation. Detect obvious circular prerequisite graphs. Narrative text changes remain independent of geometry edits; avoid expensive rebakes where separate cache stages exist.
- An imported test level can be edited and played without inventing quests, narrative or campaign effects. Any compatibility mission wrapper preserves verified behavior and is explicitly identified.

### Performance and rollout
- Compare identical camera paths, resolution, light counts and combat activity before and after. Measure median and tail frame times, CPU update costs, GPU lighting/distortion passes, table upload cost, draw calls and texture memory. Use GPU timer queries where supported without blocking readbacks.
- No fixed FPS target was specified; preserve existing responsiveness and make quality/performance trade-offs explicit to the owner.
- Keep debug toggles for old/new lighting, normals, indirect, distortion, bloom and diagnostic views.
- No unrelated large rendering rewrite or expensive optional feature by default.

## 20. Decisions still to validate

The project owner favors world-space distortion and a new editor/format. The remaining details are proposed engineering choices, not established facts about the current source code:
- Exact volume formats and whether scattering/distortion can share a GPU pass efficiently.
- Best distortion target format/resolution and transparent compositing order.
- Light-table texture layout, maximum per-segment cap and selection budget.
- Actual portal visibility approximation and handling of changing door topology.
- Whether to bake material composites and indirect lighting immediately or defer.
- Material packing and emissive color/opacity compatibility with current asset data.
- Final authoring schema, editor UX, file extension and browser cache/export mechanism.
- Whether and when to enable arbitrary convex polyhedra, exact portal permission/state model, prefab linking/overrides, component/action schemas and compatibility adapters for imported gameplay metadata.
- Which destruction, geometry modifier and gameplay volume behaviors are worth implementing now versus merely representing in the new schema.
- Exact editor tool interaction/shortcut design, mission graph conditions and runtime state transitions, narrative scheduling, and campaign/save format; confirm with the story designer before committing to gameplay semantics.
- Transport presentation, travel duration, control policy, prefetch budget, in-transit save/recovery and fast travel rules; level boundaries and hyperloop/elevator transport are foundational, but these details are tunable.

The guiding principle: author sources and materials, compile expensive static spatial work, evaluate only relevant light and distortion contributions at runtime, and preserve geometry batching. Choose the simplest visual effect that works convincingly during fast 6DOF combat.
