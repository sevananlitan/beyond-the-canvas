/* library: aframep5.js
   author: craig kapp
   v0.1: 11/13/2016
   v0.2: 11/7/2017
   v0.3: 11/5/2019
   v2.0: 11/6/2020
   v2.1: 06/08/2021
   v2.2: 11/6/2023
   v2.3: 11/4/2024
   v2.4: 02/06/2026, 11/12/2026, 11/14/2026, 11/19/2026, 11/23/2026 (update: dragFunction, setClickOnRelease, setFog, VoxelField save / load,
         thumbstick presses and menu button, full-speed draw() in VR, VR phantom click and wall-cling fixes;
         VR comfort: smooth thumbstick movement, frame-rate-independent and gentler jumps;
         interaction functions on Container3D, no duplicate p5 mouse events from A-Frame;
         object physics (the 'physics' option, collideFunction, push / throwTo, a body for the user - needs the
         aframe-physics-system script) and grabbing (the 'grabbable' option, with or without physics))
*/

// A-Frame component to handle interaction events
AFRAME.registerComponent('generic-interaction-handler', {
    schema: {},

    init: function () {
        var el = this.el;

        // 2026-11-13: a mouse click waiting for the button to be released (world.setClickOnRelease)
        let pendingClick = null;

        el.addEventListener('mousedown', function (e) {
            pendingClick = null;
            try {
                // invoke the 'clickFunction' defined on this object
                // A-Frame mouse events provide intersection in detail.intersection
                let intersection;
                if (e.detail.cursorEl) {
                    // 2026-02-19: VR controller fix: always use the raycaster from the controller
                    // that initiated the click to ensure we are using the correct intersection data.
                    // This is more reliable than e.detail.intersection with multiple controllers.
                    // 2026-11-19: the hit can be on a shape inside this entity (e.g. inside a Container3D)
                    intersection = AFrameP5.getIntersectionWithin(e.detail.cursorEl.components.raycaster, el);
                }
                else {
                    intersection = e.detail.intersection;
                }

                let intersectionData = AFrameP5.generateIntersectionData(el, intersection);

                // add controller info if available
                if (intersectionData && e.detail.cursorEl) {
                    // 2026-11-12: the mouse / gaze cursor has no 'laser-controls', so report 'mouse' for it
                    // (this used to throw and fall back to 'unknown', so hand was never 'mouse')
                    let laser = e.detail.cursorEl.getAttribute('laser-controls');
                    intersectionData.hand = (laser && laser.hand) ? laser.hand : 'mouse';
                }
                else if (intersectionData) {
                    intersectionData.hand = 'mouse';
                }

                // 2026-02-19: VR controller fix: double-check that the trigger for the reported hand is actually down.
                // This prevents a phantom click event from the other controller.
                // 2026-11-14: a press only counts if that hand's trigger went down just now (pressing one trigger also
                // sends a phantom press from the other hand, which got through if that hand was holding its trigger),
                // and tracked hands (pinching, no trigger) are left alone - see AFrameP5.isPhantomPress
                if (intersectionData && AFrameP5.isPhantomPress(intersectionData.hand, e.detail.cursorEl)) {
                    return;
                }

                // 2026-11-13: dragFunction - this press belongs to this entity until the button is released
                // 2026-11-19: one drag per press - if a shape inside this entity already started one, it keeps it
                if (intersectionData && el.eRef.dragFunction && !e.aframep5DragStarted) {
                    e.aframep5DragStarted = true;
                    AFrameP5.startDrag(el, intersectionData.hand);
                }

                // 2026-11-13: world.setClickOnRelease - hold on to mouse clicks until the button is released
                // (see the 'mouseup' listener below)
                if (AFrameP5.click_onRelease && intersectionData && intersectionData.hand === 'mouse') {
                    pendingClick = intersectionData;
                    return;
                }

                if (el.eRef.clickFunction) {
                    el.eRef.clickFunction(el.eRef, intersectionData);
                }

            } catch (err) {
                console.error("Error in clickFunction listener:", err);
            }
        });

        // 2026-11-19: moving the pointer from one shape to another inside this entity (e.g. inside a Container3D) sends
        // 'mouseleave' for the first shape and then 'mouseenter' for the next, and both bubble up to here. So a leave
        // that comes from inside is held until the next frame (see tick), and cancelled if the same pointer enters again.
        let pendingLeaves = new Set();
        this.pendingLeaves = pendingLeaves;

        el.addEventListener('mouseenter', function (e) {
            let cursor = e.detail ? e.detail.cursorEl : null;
            if (pendingLeaves.has(cursor)) {
                pendingLeaves.delete(cursor);
                return;
            }
            try {
                // invoke the 'enterFunction' defined on this object
                el.eRef.enterFunction(el.eRef);
            } catch (err) {

            }
        });

        el.addEventListener('mouseleave', function (e) {
            if (e.target !== el) {
                pendingLeaves.add(e.detail ? e.detail.cursorEl : null);
                return;
            }
            try {
                // invoke the 'leaveFunction' defined on this object
                el.eRef.leaveFunction(el.eRef);
            } catch (err) {

            }
        });

        // 2026-11-14: everything that happens when a hand lets go of this entity
        let release = function (upHand) {
            // 2026-11-13: dragFunction - the drag is over (A-Frame sends 'mouseup' to the pressed entity, even if
            // the button is released somewhere else)
            // 2026-11-14: only for the hand that let go (releasing one trigger mustn't end the other hand's drag)
            AFrameP5.endDrag(el, upHand);

            // 2026-11-13: world.setClickOnRelease - the click counts only if the mouse wasn't dragged
            // (A-Frame sends 'mouseup' to the object that was pressed even if the mouse is released somewhere else).
            // The hit data is from where the button was pressed.
            if (pendingClick) {
                let hit = pendingClick;
                pendingClick = null;
                if (AFrameP5.pointer_dragDistance <= AFrameP5.click_dragTolerance && el.eRef.clickFunction) {
                    try {
                        el.eRef.clickFunction(el.eRef, hit);
                    } catch (err) {
                        console.error("Error in clickFunction listener:", err);
                    }
                }
            }

            try {
                // invoke the 'upFunction' defined on this object
                el.eRef.upFunction(el.eRef);
            } catch (err) {

            }
        };
        this.release = release;
        this.pendingRelease = null;

        // 2026-11-19: hands whose release is being handled right now (see below)
        let releasing = new Set();

        let _this = this;
        el.addEventListener('mouseup', function (e) {
            // 2026-11-14: which hand let go? Releasing one trigger also sends a phantom release from the other hand.
            // If this hand's trigger still reads as held, the release could be a phantom - or a real one that arrived
            // just before the trigger state caught up (the Quest does that) - so wait a moment to see (see tick)
            let upCursor = e.detail ? e.detail.cursorEl : null;
            let upLaser = upCursor ? upCursor.getAttribute('laser-controls') : null;
            let upHand = (upLaser && upLaser.hand) ? upLaser.hand : 'mouse';

            // 2026-11-19: if the pointer moved to another shape while the button was held, releasing it sends two
            // 'mouseup's at once: one to the shape under the pointer and one to the shape that was pressed. When both
            // are inside this entity (e.g. two shapes in a Container3D), only the first one counts.
            if (releasing.has(upHand)) {
                return;
            }
            releasing.add(upHand);
            queueMicrotask(function () {
                releasing.delete(upHand);
            });

            if (AFrameP5.isPhantomRelease(upHand, upCursor)) {
                _this.pendingRelease = { hand: upHand, time: performance.now() };
                return;
            }
            release(upHand);
        });
    }, // end init

    // 2024-11-10: Added support for object-specific tick functions
    tick: function () {
        // 2026-11-14: a release that was waiting for its trigger: real if the trigger has now been let go,
        // a phantom (dropped) if the trigger is still held after a quarter of a second
        if (this.pendingRelease) {
            let hand = this.pendingRelease.hand;
            let held = hand === 'left' ? AFrameP5.controller_leftTriggerDown : AFrameP5.controller_rightTriggerDown;
            if (!held) {
                this.pendingRelease = null;
                this.release(hand);
            }
            else if (performance.now() - this.pendingRelease.time > 250) {
                this.pendingRelease = null;
            }
        }

        // 2026-11-19: a pointer that left a shape inside this entity and didn't move onto another one has left the entity
        if (this.pendingLeaves.size > 0) {
            let count = this.pendingLeaves.size;
            this.pendingLeaves.clear();
            for (let i = 0; i < count; i++) {
                try {
                    this.el.eRef.leaveFunction(this.el.eRef);
                } catch (err) {

                }
            }
        }

        if (this.el.eRef.tickFunction) {
            this.el.eRef.tickFunction(this.el.eRef);
        }
    }
});


// A-Frame components to handle VR controller interaction (right & left hands)
// 2026-11-12: lines up each hand's "pointer frame" with its laser (so objects attached with addToController point
// the same way as the laser), and draws the laser the way world.setControllerPointer asks: the thin A-Frame line,
// a thicker 3D beam, or nothing at all (pointing and clicking keep working either way)
AFRAME.registerComponent('controller-pointer', {
    schema: {
        hand: { default: 'right' }
    },

    init: function () {
        // the beam: a cylinder that runs from 0 to -1 along Z (it gets stretched to the right length every frame)
        let geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 8);
        geometry.rotateX(-Math.PI / 2);
        geometry.translate(0, 0, -0.5);
        this.beamMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
        this.beam = new THREE.Mesh(geometry, this.beamMaterial);
        this.beam.visible = false;

        this.forward = new THREE.Vector3(0, 0, -1);
        this.direction = new THREE.Vector3();
    },

    tick: function () {
        let raycaster = this.el.components.raycaster;
        let frame = this.el.pointerFrame;
        if (!raycaster || !frame || !frame.object3D) {
            return;
        }
        if (this.beam.parent !== this.el.object3D) {
            this.el.object3D.add(this.beam);
        }

        // 1. line the frame up with the laser (the raycaster's origin and direction are relative to the hand).
        // 2026-11-12: the frame sits ON the laser line, at the point closest to the controller's grip (where your hand
        // is). Held objects are centered on the laser, without starting a few cm in front of your hand like the laser does
        this.direction.copy(raycaster.data.direction).normalize();
        let alongLaser = raycaster.data.origin.x * this.direction.x + raycaster.data.origin.y * this.direction.y + raycaster.data.origin.z * this.direction.z;
        frame.object3D.position.copy(raycaster.data.origin).addScaledVector(this.direction, -alongLaser);
        frame.object3D.quaternion.setFromUnitVectors(this.forward, this.direction);

        // the beam starts exactly where the laser starts
        this.beam.position.copy(raycaster.data.origin);
        this.beam.quaternion.copy(frame.object3D.quaternion);

        // 2. draw the laser (only once a controller is actually connected)
        let connected = !!this.el.components['tracked-controls'];
        let settings = AFrameP5.pointer_settings[this.data.hand];
        let useLine = connected && settings.visible && !(settings.thickness > 0);
        let useBeam = connected && settings.visible && settings.thickness > 0;

        if (connected) {
            if (raycaster.data.showLine !== useLine) {
                this.el.setAttribute('raycaster', 'showLine', useLine);
            }
            let color = 'rgb(' + settings.red + ',' + settings.green + ',' + settings.blue + ')';
            if (useLine && raycaster.data.lineColor !== color) {
                this.el.setAttribute('raycaster', 'lineColor', color);
            }
        }

        this.beam.visible = useBeam;
        if (useBeam) {
            // the beam stops where the laser hits something (or goes 5 meters if it doesn't hit anything)
            let length = 5;
            if (raycaster.intersections.length > 0) {
                length = raycaster.intersections[0].distance;
            }
            this.beam.scale.set(settings.thickness, settings.thickness, length);
            this.beamMaterial.color.setRGB(settings.red / 255, settings.green / 255, settings.blue / 255);
        }
    }
});

AFRAME.registerComponent('vrcontroller-righthand', {

    schema: {},

    init: function () {
        var el = this.el;

        el.addEventListener('triggerdown', function (e) {
            AFrameP5.controller_rightTriggerDown = true;
            AFrameP5.controller_rightTriggerDownTime = performance.now();
        });

        el.addEventListener('triggerup', function (e) {
            AFrameP5.controller_rightTriggerDown = false;
            // 2026-11-14: letting go of the trigger ends this hand's drag (whatever order the release events come in)
            AFrameP5.endDragForHand('right');
        });

        el.addEventListener('gripdown', function (e) {
            AFrameP5.controller_rightGripDown = true;
        });

        el.addEventListener('gripup', function (e) {
            AFrameP5.controller_rightGripDown = false;
        });

        el.addEventListener('abuttondown', function (e) {
            AFrameP5.controller_aButtonDown = true;
        });

        el.addEventListener('abuttonup', function (e) {
            AFrameP5.controller_aButtonDown = false;
        });

        el.addEventListener('bbuttondown', function (e) {
            AFrameP5.controller_bButtonDown = true;
        });

        el.addEventListener('bbuttonup', function (e) {
            AFrameP5.controller_bButtonDown = false;
        });

        el.addEventListener('thumbstickmoved', function (e) {
            AFrameP5.controller_rightThumbstickRawData = {
                x: e.detail.x,
                y: e.detail.y
            };
            AFrameP5.controller_rightThumbstickDirection = AFrameP5.thumbstickDirection(e.detail.x, e.detail.y);

            // check to see if the thumbstick is currently "moving" (i.e. not in its resting state)
            if (AFrameP5.controller_rightThumbstickDirection) {
                AFrameP5.controller_rightThumbstickMoving = true;
            }
            else {
                AFrameP5.controller_rightThumbstickMoving = false;
            }
        });

        // 2026-11-14: pressing the thumbstick in (like a button)
        el.addEventListener('thumbstickdown', function (e) {
            AFrameP5.controller_rightThumbstickPressed = true;
        });

        el.addEventListener('thumbstickup', function (e) {
            AFrameP5.controller_rightThumbstickPressed = false;
        });
    }
});

AFRAME.registerComponent('vrcontroller-lefthand', {

    schema: {},

    init: function () {
        var el = this.el;

        el.addEventListener('triggerdown', function (e) {
            AFrameP5.controller_leftTriggerDown = true;
            AFrameP5.controller_leftTriggerDownTime = performance.now();
        });

        el.addEventListener('triggerup', function (e) {
            AFrameP5.controller_leftTriggerDown = false;
            AFrameP5.endDragForHand('left');
        });

        el.addEventListener('gripdown', function (e) {
            AFrameP5.controller_leftGripDown = true;
        });

        el.addEventListener('gripup', function (e) {
            AFrameP5.controller_leftGripDown = false;
        });

        el.addEventListener('xbuttondown', function (e) {
            AFrameP5.controller_xButtonDown = true;
        });

        el.addEventListener('xbuttonup', function (e) {
            AFrameP5.controller_xButtonDown = false;
        });

        el.addEventListener('ybuttondown', function (e) {
            AFrameP5.controller_yButtonDown = true;
        });

        el.addEventListener('ybuttonup', function (e) {
            AFrameP5.controller_yButtonDown = false;
        });

        el.addEventListener('menudown', function (e) {
            AFrameP5.controller_leftMenuButtonDown = true;
        });

        // 2026-11-14: EXPERIMENTAL - the menu button on Meta Quest controllers. A-Frame doesn't name this button
        // for Quest controllers (so 'menudown' never fires), but the Quest browser reports it as button 12
        // (tested on a Quest, 2026-11-14). This isn't documented by Meta or A-Frame, so it could change in a
        // future browser update. We only read button 12 on Meta / Oculus controllers.
        let isMetaController = function () {
            let tracked = el.components['tracked-controls'];
            let profiles = (tracked && tracked.controller && tracked.controller.profiles) || [];
            return profiles.some(function (p) {
                return p.indexOf('meta-quest') === 0 || p.indexOf('oculus-touch') === 0;
            });
        };

        el.addEventListener('buttondown', function (e) {
            if (e.detail.id === 12 && isMetaController()) {
                AFrameP5.controller_leftMenuButtonDown = true;
            }
        });

        el.addEventListener('buttonup', function (e) {
            if (e.detail.id === 12 && isMetaController()) {
                AFrameP5.controller_leftMenuButtonDown = false;
            }
        });

        el.addEventListener('menuup', function (e) {
            AFrameP5.controller_leftMenuButtonDown = false;
        });

        el.addEventListener('thumbstickmoved', function (e) {
            AFrameP5.controller_leftThumbstickRawData = {
                x: e.detail.x,
                y: e.detail.y
            };
            AFrameP5.controller_leftThumbstickDirection = AFrameP5.thumbstickDirection(e.detail.x, e.detail.y);

            // check to see if the thumbstick is currently "moving" (i.e. not in its resting state)
            if (AFrameP5.controller_leftThumbstickDirection) {
                AFrameP5.controller_leftThumbstickMoving = true;
            }
            else {
                AFrameP5.controller_leftThumbstickMoving = false;
            }
        });

        // 2026-11-14: pressing the thumbstick in (like a button)
        el.addEventListener('thumbstickdown', function (e) {
            AFrameP5.controller_leftThumbstickPressed = true;
        });

        el.addEventListener('thumbstickup', function (e) {
            AFrameP5.controller_leftThumbstickPressed = false;
        });

    }

});

// A-Frame component to compute intersection points with objects in the scene
AFRAME.registerComponent('cursor-ray', {

    // 2026-11-14: the entity this pointer is aiming at is now read from the raycaster's own list every frame
    // (see tick). It used to be tracked from 'raycaster-intersection' events, which lost track of an entity
    // when something in front of it moved out of the way (e.g. a palette held in front of a painting canvas),
    // so overFunction / dragFunction stopped running until the pointer left the entity and came back.
    init: function () {
        this.entityIntersected = null;
    },

    tick: function () {
        // 2026-11-12: which hand is pointing ('left' / 'right', or 'mouse' for the mouse / gaze cursor) -
        // each hand runs this separately
        let laser = this.el.getAttribute('laser-controls');
        let hand = (laser && laser.hand) ? laser.hand : 'mouse';

        // the nearest entity this pointer is aiming at (the raycaster sorts what it hits, nearest first)
        let raycaster = this.el.components.raycaster;
        this.entityIntersected = (raycaster && raycaster.intersectedEls.length > 0) ? raycaster.intersectedEls[0] : null;

        // 2026-11-13: dragFunction - if this hand is dragging but no longer pointing at the entity it pressed on,
        // forget the previous point (so the line doesn't jump across the gap when it comes back)
        // 2026-11-19: (the pointer can also be on a shape inside it, e.g. inside a Container3D)
        let dragEl = AFrameP5.drag_entities[hand];
        let onDragEl = !!(dragEl && this.entityIntersected && dragEl.contains(this.entityIntersected));
        if (dragEl && !onDragEl) {
            AFrameP5.drag_previous[hand] = null;
        }

        // no intersections
        if (!this.entityIntersected) {
            return;
        }

        // 2026-11-19: the entity being pointed at and the entities it's inside (e.g. a Container3D) each get their
        // overFunction / dragFunction, innermost first (the same way clickFunction works)
        for (let target = this.entityIntersected; target && target !== this.el.sceneEl; target = target.parentElement) {
            let eRef = target.eRef;
            if (!eRef || !target.hasAttribute('generic-interaction-handler')) {
                continue;
            }
            let dragging = onDragEl && target === dragEl && eRef.dragFunction;

            // make sure the entity in question has a handler in place for this kind of interaction
            if (!eRef.overFunction && !dragging) {
                continue;
            }

            // compute intersection
            let intersection = AFrameP5.getIntersectionWithin(raycaster, target);

            let intersectionData = AFrameP5.generateIntersectionData(target, intersection);
            if (intersectionData) {
                intersectionData.hand = hand;
            }

            // call the 'overFunction' on this entity
            if (eRef.overFunction) {
                try {
                    eRef.overFunction(eRef, intersectionData);
                } catch (err) {
                    console.error("Error in overFunction:", err);
                }
            }

            // 2026-11-13: call the 'dragFunction' while a press that started on this entity is held down.
            // hit.previousPoint2d / previousPoint3d are where this hand was pointing on the previous frame
            // (null at the start of a drag, and after the pointer comes back onto the entity)
            if (dragging && intersectionData) {
                let previous = AFrameP5.drag_previous[hand];
                intersectionData.previousPoint2d = previous ? previous.point2d : null;
                intersectionData.previousPoint3d = previous ? previous.point3d : null;
                AFrameP5.drag_previous[hand] = {
                    point2d: intersectionData.point2d ? { x: intersectionData.point2d.x, y: intersectionData.point2d.y } : null,
                    point3d: { x: intersectionData.point3d.x, y: intersectionData.point3d.y, z: intersectionData.point3d.z }
                };
                try {
                    eRef.dragFunction(eRef, intersectionData);
                } catch (err) {
                    console.error("Error in dragFunction:", err);
                }
            }
        }

    }
});


AFRAME.registerComponent('rotation-and-position-reader', {

    init: function () {
        // working variables
        this.position = new THREE.Vector3();
        this.quaternion = new THREE.Quaternion();
        this.scale = new THREE.Vector3();
        this.stickQuaternion = new THREE.Quaternion();
        this.stickForward = new THREE.Vector3();
        this.stickRight = new THREE.Vector3();

        // set initial world position
        this.el.object3D.getWorldPosition(AFrameP5.camera_positionWorld);
    },

    tick: function (time, timeDelta) {
        if (timeDelta <= 0) return;

        // 1. Get current position (includes WASD movement from A-Frame)
        let currentWorldPos = new THREE.Vector3();
        this.el.object3D.getWorldPosition(currentWorldPos);
        let floorLevel = AFrameP5.gravity_floorY + 1.6;

        // 2026-11-14: this frame's length compared to a 60fps frame (1 on a desktop, 0.67 on a 90Hz headset). Capped
        // at 50ms so a long pause (e.g. switching tabs) can't move the user far enough to pass through a thin floor
        let frameScale = Math.min(timeDelta, 50) / (1000 / 60);

        // 2026-11-12: on the very first tick, accept the starting position as the "safe" position. Otherwise the move
        // from (0,0,0) (where camera_positionWorld can start) to the real starting position is treated as a collision,
        // which could leave the user stuck underneath a solid floor that sits at ground level (e.g. a voxel floor)
        if (!this.hasStarted) {
            AFrameP5.camera_positionWorld.copy(currentWorldPos);
            this.hasStarted = true;
        }

        // 2. Physics: Grounding and Gravity
        if (AFrameP5.gravity_enabled && AFrameP5.step_rise_remaining > 0) {
            // 2026-11-12: auto step-up in progress - rise smoothly onto the step instead of applying gravity
            let rise = Math.min(AFrameP5.step_rise_speed * (timeDelta / 16), AFrameP5.step_rise_remaining);
            AFrameP5.world_instance_reference.camera.holder.object3D.position.y += rise;
            currentWorldPos.y += rise;
            AFrameP5.step_rise_remaining -= rise;
            AFrameP5.user_velocity_y = 0;
            AFrameP5.user_is_grounded = true;
        }
        else if (AFrameP5.gravity_enabled) {
            // Proactive probe for grounding: check 10cm below feet level
            let probe = currentWorldPos.clone();
            probe.y -= 0.1;

            // 2026-11-14: the probe is 2cm narrower than the user, so a wall the user is touching doesn't count as
            // ground. Pushing into a wall leaves the user a hair's breadth from it, and currentWorldPos (read from the
            // less precise world matrix) can then be inside the wall - the user would hang on it in mid-air and could
            // jump off it again (found with the obstacle course)
            let onFloor = (currentWorldPos.y <= floorLevel + 0.05);
            let onObject = AFrameP5.isColliding(probe, 0.38);

            if ((onFloor || onObject) && AFrameP5.user_velocity_y <= 0) {
                // GROUNDED: Stop falling
                AFrameP5.user_is_grounded = true;
                AFrameP5.user_velocity_y = 0;

                // Snap to floor if below it
                if (onFloor && currentWorldPos.y < floorLevel) {
                    let correction = floorLevel - currentWorldPos.y;
                    AFrameP5.world_instance_reference.camera.holder.object3D.position.y += correction;
                    currentWorldPos.y = floorLevel;
                }
            } else {
                // FALLING: Apply gravity
                AFrameP5.user_is_grounded = false;
                AFrameP5.user_velocity_y -= AFrameP5.gravity_strength * (timeDelta / 16);
                if (AFrameP5.user_velocity_y < -AFrameP5.gravity_maxFallSpeed) {
                    AFrameP5.user_velocity_y = -AFrameP5.gravity_maxFallSpeed;
                }
                // 2026-11-14: the velocity is in meters per frame at 60fps, so scale the movement by the frame time
                // too (it wasn't, so on a 90Hz headset jumps went 1.5x higher than on a desktop)
                let fallStep = AFrameP5.user_velocity_y * frameScale;
                AFrameP5.world_instance_reference.camera.holder.object3D.position.y += fallStep;
                currentWorldPos.y += fallStep;
            }
        }

        // 2026-11-14: smooth thumbstick movement (see world.moveUserBasedOnControllerThumbstick). Moving here, on
        // every displayed frame, instead of once per draw() avoids judder on headsets that run faster than 60fps
        this.addStickMovement(frameScale);

        // 3. Apply custom nudge
        if (AFrameP5.camera_nudge_dirty) {
            let nudge = new THREE.Vector3(AFrameP5.camera_nudge_values.x, AFrameP5.camera_nudge_values.y, AFrameP5.camera_nudge_values.z);
            AFrameP5.world_instance_reference.camera.holder.object3D.position.add(nudge);
            currentWorldPos.add(nudge);

            AFrameP5.camera_nudge_values.x = 0;
            AFrameP5.camera_nudge_values.y = 0;
            AFrameP5.camera_nudge_values.z = 0;
            AFrameP5.camera_nudge_dirty = false;
        }

        // 4. Resolve Collisions (WASD + Gravity/Nudge)
        let safePos = AFrameP5.camera_positionWorld.clone();
        let movement = currentWorldPos.clone().sub(safePos);
        let finalPos = safePos.clone();

        // Resolve Horizontal (X & Z) with 'Lift' to avoid floor snags
        let liftPos = finalPos.clone();
        liftPos.y += 0.1;

        // Check for "creeping" state
        let isCreeping = false;
        if (AFrameP5.creeping_mode) {
            if (AFrameP5.creeping_mode.controller === "leftTrigger" && AFrameP5.controller_leftTriggerDown) isCreeping = true;
            if (AFrameP5.creeping_mode.controller === "rightTrigger" && AFrameP5.controller_rightTriggerDown) isCreeping = true;
            if (AFrameP5.creeping_mode.controller === "leftGrip" && AFrameP5.controller_leftGripDown) isCreeping = true;
            if (AFrameP5.creeping_mode.controller === "rightGrip" && AFrameP5.controller_rightGripDown) isCreeping = true;
            if (AFrameP5.creeping_mode.key) {
                let k = AFrameP5.creeping_mode.key.toLowerCase();
                if (AFrameP5.keyState[k]) isCreeping = true;
            }
        }

        // Resolve X
        liftPos.x += movement.x;
        let blockX = AFrameP5.isColliding(liftPos);
        if (blockX && Math.abs(movement.x) > 0.0001) {
            this.checkStepUp(finalPos, movement.x, 0);
        }
        if (isCreeping && AFrameP5.user_is_grounded && !blockX) {
            let probe = liftPos.clone(); probe.y -= 0.2; // Probing 10cm below feet
            if (!AFrameP5.isColliding(probe, 0.05) && liftPos.y > floorLevel + 0.15) blockX = true;
        }
        if (blockX) {
            finalPos.x = safePos.x;
            liftPos.x = safePos.x;
        } else {
            finalPos.x += movement.x;
        }

        // Resolve Z
        liftPos.z += movement.z;
        let blockZ = AFrameP5.isColliding(liftPos);
        if (blockZ && Math.abs(movement.z) > 0.0001) {
            this.checkStepUp(finalPos, 0, movement.z);
        }
        if (isCreeping && AFrameP5.user_is_grounded && !blockZ) {
            let probe = liftPos.clone(); probe.y -= 0.2; // Probing 10cm below feet
            if (!AFrameP5.isColliding(probe, 0.05) && liftPos.y > floorLevel + 0.15) blockZ = true;
        }
        if (blockZ) {
            finalPos.z = safePos.z;
        } else {
            finalPos.z += movement.z;
        }

        // Resolve Vertical (Y)
        finalPos.y += movement.y;
        let ignoredCollision = false;

        if (AFrameP5.isColliding(finalPos)) {
            if (movement.y > 0) { // Ceiling Impact check
                // Check if this is a "real" ceiling impact or just feet dragging
                // (which can happen when jumping off a surface)
                if (AFrameP5.isColliding(finalPos, 0.4, true) == false) {
                    ignoredCollision = true;
                }

                if (!ignoredCollision) {
                    finalPos.y = safePos.y;
                    AFrameP5.user_velocity_y = 0;
                }
            } else {
                // Downward collision -> Snap to surface
                let low = safePos.y, high = finalPos.y;
                for (let i = 0; i < 5; i++) {
                    let mid = (low + high) / 2;
                    let t = finalPos.clone();
                    t.y = mid;
                    if (AFrameP5.isColliding(t)) high = mid;
                    else low = mid;
                }
                finalPos.y = low;
                AFrameP5.user_velocity_y = 0;
                AFrameP5.user_is_grounded = true;
            }
        }

        // 4.5 Emergency Unstuck: If we are STILL colliding, try to move UP
        if (!ignoredCollision && AFrameP5.isColliding(finalPos)) {
            let unstuckPos = finalPos.clone();
            for (let i = 1; i <= 30; i++) { // try up to 3 meters
                unstuckPos.y += 0.1;
                if (!AFrameP5.isColliding(unstuckPos)) {
                    finalPos.y = unstuckPos.y;
                    AFrameP5.user_velocity_y = 0;
                    AFrameP5.user_is_grounded = true;
                    break;
                }
            }
        }

        // 5. Apply corrections back to the rig
        let rigCorrection = finalPos.clone().sub(currentWorldPos);
        AFrameP5.world_instance_reference.camera.holder.object3D.position.add(rigCorrection);

        // 6. Store safe world position
        AFrameP5.camera_positionWorld.copy(finalPos);

        // 2026-11-12: gravity debug readout (see world.setDebug) - restored, it had been removed by accident.
        // Updated a few times a second (changing text every frame is slow).
        if (AFrameP5.debug_enabled && AFrameP5.debug_el) {
            this.debugCounter = (this.debugCounter || 0) + 1;
            if (this.debugCounter % 10 == 0) {
                let msg = `Grounded: ${AFrameP5.user_is_grounded}\nVelY: ${AFrameP5.user_velocity_y.toFixed(3)}\nPos: ${finalPos.x.toFixed(2)}, ${finalPos.y.toFixed(2)}, ${finalPos.z.toFixed(2)}`;
                AFrameP5.debug_el.setAttribute('text', 'value', msg);
            }
        }

        // Update camera state
        AFrameP5.camera_semaphore = true;
        AFrameP5.camera_positionLocal = this.el.object3D.position;

        // Rotation decomposition
        this.el.object3D.matrixWorld.decompose(this.position, this.quaternion, this.scale);
        AFrameP5.camera_rotation = new THREE.Euler().setFromQuaternion(this.quaternion, this.el.object3D.rotation.order);
    },

    // 2026-11-14: thumbstick movement for each hand that world.moveUserBasedOnControllerThumbstick was called for
    // recently (it's called from draw(); 150ms without a call means the sketch stopped asking for it). Reads the
    // stick and the head direction on every frame and adds the move to the nudge, so collisions still apply.
    addStickMovement: function (frameScale) {
        let now = performance.now();
        for (let hand of ['left', 'right']) {
            let settings = AFrameP5.stick_locomotion[hand];
            if (now - settings.lastCall > 150) continue;

            let data = (hand == 'left') ? AFrameP5.controller_leftThumbstickRawData : AFrameP5.controller_rightThumbstickRawData;
            if (!data || (data.x == 0 && data.y == 0)) continue;

            // same direction math as world.moveUser360: forward / right of the head, flattened onto the ground
            this.el.object3D.getWorldQuaternion(this.stickQuaternion);
            this.stickForward.set(0, 0, -1).applyQuaternion(this.stickQuaternion);
            this.stickRight.set(1, 0, 0).applyQuaternion(this.stickQuaternion);
            this.stickForward.y = 0;
            this.stickForward.normalize();
            this.stickRight.y = 0;
            this.stickRight.normalize();

            let step = settings.speed * frameScale;
            let dx = (this.stickForward.x * -data.y + this.stickRight.x * data.x) * step;
            let dz = (this.stickForward.z * -data.y + this.stickRight.z * data.x) * step;
            AFrameP5.world_instance_reference.camera.nudgePosition(dx, 0, dz);
        }
    },

    // 2026-11-12: auto step-up. Called when a sideways move (dx, dz) from basePos is blocked. If the user would fit
    // a little higher (up to gravity_stepHeight), start a smooth rise - the blocked move then succeeds on a later
    // frame, once the user is high enough. Walls taller than the step height never fit, so they still block.
    checkStepUp: function (basePos, dx, dz) {
        if (!AFrameP5.gravity_enabled || AFrameP5.gravity_stepHeight <= 0) return;
        if (!AFrameP5.user_is_grounded || AFrameP5.step_rise_remaining > 0) return;

        // 2026-11-12: if we already checked near here (within 10cm, pushing the same way) and there was no step, don't
        // check again - pushing into or sliding along a wall would otherwise run lots of extra collision tests each frame
        if (this.noStepPos && this.noStepPos.distanceToSquared(basePos) < 0.01 &&
            this.noStepDx == Math.sign(dx) && this.noStepDz == Math.sign(dz)) {
            return;
        }

        // reuse the same vectors every time (instead of making new ones each frame)
        if (!this.stepAbove) {
            this.stepAbove = new THREE.Vector3();
            this.stepAhead = new THREE.Vector3();
            this.noStepPos = new THREE.Vector3(Infinity, Infinity, Infinity);
        }
        let above = this.stepAbove;
        let ahead = this.stepAhead;

        // 2026-11-12: the horizontal collision test already lifts the user 0.1m, so rise at most (stepHeight - 0.1)
        // - otherwise ledges about 0.1m taller than stepHeight could be climbed
        for (let h = 0.1; h <= AFrameP5.gravity_stepHeight - 0.1 + 0.001; h += 0.1) {
            // the horizontal collision test is done 0.1m above the user's position, so test the same way here
            above.set(basePos.x, basePos.y + 0.1 + h, basePos.z);
            ahead.set(basePos.x + dx, basePos.y + 0.1 + h, basePos.z + dz);

            // there must be room to rise straight up (no low ceiling) and room on top of the step
            if (!AFrameP5.isColliding(above) && !AFrameP5.isColliding(ahead)) {
                AFrameP5.step_rise_remaining = h;
                return;
            }
        }

        // no step here - remember that until the user moves or pushes a different way
        this.noStepPos.copy(basePos);
        this.noStepDx = Math.sign(dx);
        this.noStepDz = Math.sign(dz);
    }
});


AFRAME.registerComponent('voxel-grid', {
    schema: {
        width: { type: 'int', default: 32 },
        height: { type: 'int', default: 32 },
        depth: { type: 'int', default: 32 }
    },

    init: function () {
        this.voxels = new Map();
        this.isDirty = false;

        // Setup mesh
        this.geometry = new THREE.BufferGeometry();
        // Default material for vertex colors (no texture)
        this.baseMaterial = new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.8,
            metalness: 0.0,
            side: THREE.FrontSide
        });
        this.mesh = new THREE.Mesh(this.geometry, this.baseMaterial);
        this.el.setObject3D('mesh', this.mesh);

        // Cache for materials created from assets
        this.materials = { 'null': this.baseMaterial };
    },

    add: function (x, y, z, r, g, b, asset) {
        // bounds check
        if (x < 0 || x >= this.data.width || y < 0 || y >= this.data.height || z < 0 || z >= this.data.depth) return;

        const key = (x << 20) + (y << 10) + z;

        let voxelData;
        // Check if r is a per-face object
        if (typeof r === 'object' && r !== null && ('px' in r || 'nx' in r || 'py' in r || 'ny' in r || 'pz' in r || 'nz' in r)) {
            voxelData = { faces: {} };
            const faceKeys = ['px', 'nx', 'py', 'ny', 'pz', 'nz'];
            faceKeys.forEach(f => {
                const fData = r[f] || {};
                voxelData.faces[f] = {
                    r: (fData.red !== undefined ? fData.red : (fData.r !== undefined ? fData.r : 255)) / 255,
                    g: (fData.green !== undefined ? fData.green : (fData.g !== undefined ? fData.g : 255)) / 255,
                    b: (fData.blue !== undefined ? fData.blue : (fData.b !== undefined ? fData.b : 255)) / 255,
                    asset: fData.asset || null
                };
            });
        } else {
            // Uniform voxel
            const val = {
                r: (r !== undefined ? r : 255) / 255,
                g: (g !== undefined ? g : 255) / 255,
                b: (b !== undefined ? b : 255) / 255,
                asset: asset || null
            };
            voxelData = {
                faces: {
                    px: val, nx: val, py: val, ny: val, pz: val, nz: val
                }
            };
        }

        this.voxels.set(key, voxelData);
        this.isDirty = true;
    },

    remove: function (x, y, z) {
        const key = (x << 20) + (y << 10) + z;
        if (this.voxels.delete(key)) {
            this.isDirty = true;
        }
    },

    tick: function () {
        if (this.isDirty) {
            this.updateMesh();
            this.isDirty = false;
        }
    },

    getVoxel: function (x, y, z) {
        // 2026-11-12: a chunk that was just created may not be set up yet (collision checks can reach it first)
        if (!this.voxels) return null;
        if (x < 0 || x >= this.data.width || y < 0 || y >= this.data.height || z < 0 || z >= this.data.depth) return null;
        return this.voxels.get((x << 20) + (y << 10) + z);
    },

    updateMesh: function () {
        const { width, height, depth } = this.data;
        const dims = [width, height, depth];

        const quads = [];

        // Greedy meshing algorithm
        // Sweep over 3 axes
        for (let d = 0; d < 3; ++d) {
            let u, v, flip;
            if (d === 0) { u = 2; v = 1; flip = true; } // X: U=Z, V=Y. ZxY=-X (flip)
            else if (d === 1) { u = 0; v = 2; flip = true; } // Y: U=X, V=Z. XxZ=-Y (flip)
            else { u = 0; v = 1; flip = false; } // Z: U=X, V=Y. XxY=Z (no flip)

            let x = [0, 0, 0];
            let q = [0, 0, 0];
            q[d] = 1;

            // Mask size: dims[u] * dims[v]
            const mask = new Array(dims[u] * dims[v]);

            // Iterate through every slice position
            for (x[d] = 0; x[d] <= dims[d]; ++x[d]) {

                let n = 0;

                // Generate Mask for this slice
                for (x[v] = 0; x[v] < dims[v]; ++x[v]) {
                    for (x[u] = 0; x[u] < dims[u]; ++x[u]) {

                        // Retrieve two voxels on either side of the face
                        // Voxel 1 (Back/Left): x[d]-1
                        let x1 = [...x];
                        x1[d] -= 1;
                        let v1 = (x1[d] >= 0) ? this.getVoxel(x1[0], x1[1], x1[2]) : null;

                        // Voxel 2 (Front/Right): x[d]
                        let x2 = [...x];
                        let v2 = (x2[d] < dims[d]) ? this.getVoxel(x2[0], x2[1], x2[2]) : null;

                        let faceInfo = null;

                        // Face logic
                        if (v1 && !v2) {
                            // We see the "Front" face of v1. Normal points +d.
                            const faceKey = d === 0 ? 'px' : (d === 1 ? 'py' : 'pz');
                            const faceData = v1.faces[faceKey];
                            faceInfo = { color: faceData, asset: faceData.asset, dir: 1 };
                        } else if (!v1 && v2) {
                            // We see the "Back" face of v2. Normal points -d.
                            const faceKey = d === 0 ? 'nx' : (d === 1 ? 'ny' : 'nz');
                            const faceData = v2.faces[faceKey];
                            faceInfo = { color: faceData, asset: faceData.asset, dir: -1 };
                        }
                        // If both solid or both air, no face.

                        mask[n++] = faceInfo;
                    }
                }

                // Greedy Mesh the mask
                n = 0;
                for (let j = 0; j < dims[v]; ++j) {
                    for (let i = 0; i < dims[u];) {

                        const currentFace = mask[n];

                        if (currentFace) {
                            // Found a face, try to expand width (i / u axis)
                            let w = 1;
                            while (i + w < dims[u]) {
                                const nextFace = mask[n + w];
                                if (nextFace && nextFace.dir === currentFace.dir &&
                                    nextFace.asset === currentFace.asset &&
                                    nextFace.color.r === currentFace.color.r &&
                                    nextFace.color.g === currentFace.color.g &&
                                    nextFace.color.b === currentFace.color.b) {
                                    w++;
                                } else {
                                    break;
                                }
                            }

                            // Try to expand height (j / v axis)
                            let h = 1;
                            loopH:
                            while (j + h < dims[v]) {
                                for (let k = 0; k < w; ++k) {
                                    const nextFace = mask[n + k + h * dims[u]];
                                    if (!nextFace || nextFace.dir !== currentFace.dir ||
                                        nextFace.asset !== currentFace.asset ||
                                        nextFace.color.r !== currentFace.color.r ||
                                        nextFace.color.g !== currentFace.color.g ||
                                        nextFace.color.b !== currentFace.color.b) {
                                        break loopH;
                                    }
                                }
                                h++;
                            }

                            // Store quad info for later mesh building
                            quads.push({
                                d, u, v,
                                x: x[d],
                                i, j,
                                w, h,
                                dir: currentFace.dir,
                                color: currentFace.color,
                                asset: currentFace.asset,
                                flip: flip
                            });

                            // Clear mask
                            for (let l = 0; l < h; ++l) {
                                for (let k = 0; k < w; ++k) {
                                    mask[n + k + l * dims[u]] = null;
                                }
                            }

                            // Increment loop
                            i += w;
                            n += w;
                        } else {
                            i++;
                            n++;
                        }
                    }
                }
            }
        }

        // Build geometry from quads, grouped by asset for multi-material support
        const positions = [];
        const normals = [];
        const colors = [];
        const uvs = [];

        // Map quads by asset
        const assetGroups = {};
        quads.forEach(q => {
            const assetKey = String(q.asset);
            if (!assetGroups[assetKey]) assetGroups[assetKey] = [];
            assetGroups[assetKey].push(q);
        });

        const sortedAssetKeys = Object.keys(assetGroups);
        const materialsArray = [];
        this.geometry.clearGroups();

        let vertexOffset = 0;

        sortedAssetKeys.forEach((assetKey, index) => {
            const groupQuads = assetGroups[assetKey];
            const groupStart = vertexOffset;

            groupQuads.forEach(q => {
                const getPos = (du, dv) => {
                    const p = [0, 0, 0];
                    p[q.d] = q.x;
                    p[q.u] = q.i + du;
                    p[q.v] = q.j + dv;
                    return p;
                };

                const p0 = getPos(0, 0);
                const p1 = getPos(q.w, 0);
                const p2 = getPos(q.w, q.h);
                const p3 = getPos(0, q.h);

                const isCCW = q.flip ? (q.dir === -1) : (q.dir === 1);

                if (isCCW) {
                    // Normal +d (CCW in u,v)
                    positions.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
                    uvs.push(0, 0, q.w, 0, q.w, q.h, 0, 0, q.w, q.h, 0, q.h);
                } else {
                    // Normal -d (CW in u,v)
                    positions.push(...p0, ...p2, ...p1, ...p0, ...p3, ...p2);
                    uvs.push(0, 0, q.w, q.h, q.w, 0, 0, 0, 0, q.h, q.w, q.h);
                }

                // Normal
                const norm = [0, 0, 0];
                norm[q.d] = q.dir;
                for (let k = 0; k < 6; k++) normals.push(...norm);

                // Colors
                const c = q.color;
                for (let k = 0; k < 6; k++) colors.push(c.r, c.g, c.b);

                vertexOffset += 6;
            });

            const groupCount = vertexOffset - groupStart;
            this.geometry.addGroup(groupStart, groupCount, index);

            // Get or create material for this asset
            if (!this.materials[assetKey]) {
                const textureEl = document.getElementById(assetKey);
                let texture = null;
                if (textureEl && textureEl.src) {
                    texture = new THREE.TextureLoader().load(textureEl.src);
                    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
                }

                this.materials[assetKey] = new THREE.MeshStandardMaterial({
                    map: texture,
                    vertexColors: true,
                    roughness: 0.8,
                    metalness: 0.0,
                    side: THREE.FrontSide,
                    transparent: true,
                    alphaTest: 0.5 // Handle transparent pixels in voxel textures
                });
            }
            materialsArray.push(this.materials[assetKey]);
        });

        this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        this.geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
        this.geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));

        this.mesh.material = materialsArray;

        // bounding sphere and box
        this.geometry.computeBoundingSphere();
        this.geometry.computeBoundingBox();
    }
});


// 2026-11-14: keeps p5's draw() running at full speed in immersive VR. In VR the browser stops or slows down the
// normal animation loop that p5 uses. While a VR session is running, this component pauses p5's own loop and calls
// draw() itself, in step with A-Frame's frames (which run at the headset's frame rate), at p5's target frame rate
// (60 per second unless the sketch calls frameRate) - so sketches run at the same speed as on a desktop. It replaces
// the old 16 ms timer, which the Quest browser slows down to about 30 calls a second in VR.
AFRAME.registerComponent('p5-draw-driver', {
    init: function () {
        this.timeSinceDraw = 0;
        this.wasPresenting = false;
    },

    tick: function (time, delta) {
        let world = AFrameP5.world_instance_reference;
        if (!world) {
            return;
        }

        // entering VR: pause p5's own loop (we call draw from here instead); leaving VR: start it again.
        // If the sketch had stopped p5's loop itself (noLoop), leave it stopped - in VR and afterwards.
        let presenting = AFrameP5.isXRPresenting();
        if (presenting != this.wasPresenting) {
            this.wasPresenting = presenting;
            try {
                if (presenting) {
                    AFrameP5.vr_p5WasLooping = isLooping();
                    noLoop();
                }
                else if (world.loopEnabled && AFrameP5.vr_p5WasLooping) {
                    loop();
                }
            } catch (err) { }
        }

        if (!presenting || !world.loopEnabled || !AFrameP5.vr_p5WasLooping) {
            this.timeSinceDraw = 0;
            return;
        }

        let target = (typeof getTargetFrameRate === 'function') ? getTargetFrameRate() : 60;
        let step = 1000 / (target || 60);
        this.timeSinceDraw += delta;
        if (this.timeSinceDraw >= step) {
            // keep the leftover time (but never more than one step, so a long pause doesn't cause a burst of draws)
            this.timeSinceDraw = Math.min(this.timeSinceDraw - step, step);
            AFrameP5.updateP5FrameTiming();
            try {
                redraw();
            } catch (err) {
                console.error('Error in draw:', err);
            }
        }
    }
});


// 2026-11-22: runs the physics manager's per-frame work after the physics step (see AFrameP5.PhysicsManager)
AFRAME.registerComponent('aframep5-physics-ticker', {
    tock: function (time, timeDelta) {
        if (AFrameP5.physics_manager) {
            try {
                AFrameP5.physics_manager.tock(time, timeDelta);
            }
            catch (err) {
                console.error('AFrameP5 physics:', err);
            }
        }
    }
});

// 2026-11-22: moves grabbed objects with the hands (see AFrameP5.GrabManager). tock runs after all the ticks, so the
// hands are where they will be drawn
AFRAME.registerComponent('aframep5-grab-ticker', {
    tock: function (time) {
        if (AFrameP5.grab_manager) {
            try {
                AFrameP5.grab_manager.tock(time);
            }
            catch (err) {
                console.error('AFrameP5 grab:', err);
            }
        }
    }
});


AFRAME.registerComponent('voxel-field-ticker', {
    tick: function () {
        if (this.el.eRef && this.el.eRef.tick) {
            this.el.eRef.tick();
        }
    }
});


// MAIN AFrameP5 CLASS
class AFrameP5 {

    // library version
    static version = '2.4';

    // 2026-11-12: development build stamp. While this is set, every page shows a small label with the
    // build stamp (and when sketch.js was last saved) so you can confirm the browser loaded the latest files.
    // Bump it whenever the library changes during development; set it to false for a release.
    static devBuild = false;

    // internal key state tracking
    static keyState = {};

    // internal map of dynamic textures
    static entitiesUsingDynamicTextures = [];

    // controller state variables
    static controller_rightTriggerDown = false;
    // 2026-11-14: when the trigger last went down (a real press comes right after it - see isPhantomPress)
    static controller_rightTriggerDownTime = 0;
    static controller_rightGripDown = false;
    static controller_rightThumbstickDirection = false;
    static controller_rightThumbstickRawData = false;
    static controller_rightThumbstickMoving = false;
    static controller_rightThumbstickPressed = false;
    static controller_aButtonDown = false;
    static controller_bButtonDown = false;
    static controller_leftTriggerDown = false;
    static controller_leftTriggerDownTime = 0;
    static controller_leftGripDown = false;
    static controller_leftThumbstickDirection = false;
    static controller_leftThumbstickRawData = false;
    static controller_leftThumbstickMoving = false;
    static controller_leftThumbstickPressed = false;
    static controller_xButtonDown = false;
    static controller_yButtonDown = false;
    static controller_leftMenuButtonDown = false;

    // sensitivity setting
    static controller_sensitivity = 0.95;

    // 2026-11-12: should the 3D models of the VR controllers be shown? (see world.setControllerModels)
    static controller_models_visible = true;

    // 2026-11-12: how each hand's pointer (laser) is drawn - see world.setControllerPointer.
    // thickness 0 means the standard thin A-Frame line
    static pointer_settings = {
        left: { visible: true, red: 255, green: 255, blue: 255, thickness: 0 },
        right: { visible: true, red: 255, green: 255, blue: 255, thickness: 0 }
    };

    // 2026-11-13: mouse clicks on release (see world.setClickOnRelease). When this is on, a mouse click only
    // counts if the mouse moved less than click_dragTolerance pixels between pressing and releasing -
    // a bigger move is a drag to look around. pointer_* track how far the current press has moved.
    static click_onRelease = false;
    static click_dragTolerance = 5;
    static pointer_listening = false;
    static pointer_downX = 0;
    static pointer_downY = 0;
    static pointer_dragDistance = 0;

    // 2026-11-23: where the mouse pointer was last seen on the page (see world.getPointerRay), null until it moves
    static mouse_clientX = null;
    static mouse_clientY = null;

    // 2026-11-13: dragFunction - the entity each hand ('mouse', 'left', 'right') is currently dragging on, and
    // where that hand was pointing on the previous frame (for hit.previousPoint2d / previousPoint3d)
    static drag_entities = { mouse: null, left: null, right: null };
    static drag_previous = { mouse: null, left: null, right: null };

    // snap rotation timestamp (time of the most recent call to world.snapCameraY)
    static snap_rotation_timestamp = 0;

    // gravity state variables
    // 2026-11-14: gentler defaults (they were 0.1 and 1.0 - about 37x Earth's gravity, and a fall speed of
    // 60 meters per second). 0.005 is about 1.8x Earth's gravity: with userJump's default this is a jump of
    // about 1.3 meters, high enough to get onto a 1 meter block, without the fast up-and-down that feels bad in VR
    static gravity_enabled = false;
    static gravity_strength = 0.005;
    static gravity_floorY = 0;
    static gravity_maxFallSpeed = 0.15;
    static user_velocity_y = 0;
    static user_is_grounded = false;

    // 2026-11-12: auto step-up (stairs) state
    static gravity_stepHeight = 0;      // tallest ledge the user will automatically step onto (0 = off)
    static step_rise_remaining = 0;     // how much higher the user still has to rise to finish a step-up
    static step_rise_speed = 0.05;      // meters per frame (at 60fps) to rise during a step-up

    // 2026-11-14: smooth thumbstick movement - the speed for each hand and when the sketch last asked for it
    // (set by world.moveUserBasedOnControllerThumbstick, applied every frame by rotation-and-position-reader)
    static stick_locomotion = {
        left: { speed: 0, lastCall: 0 },
        right: { speed: 0, lastCall: 0 }
    };

    // creeping state
    static creeping_mode = false;

    // debug state
    static debug_enabled = false;
    static debug_el = null;

    // camera state variables
    static camera_semaphore = false;
    static camera_positionWorld = new THREE.Vector3();
    static camera_rotation = new THREE.Vector3();
    static camera_positionLocal = new THREE.Euler();
    static camera_nudge_values = {
        x: 0,
        y: 0,
        z: 0
    };
    static camera_nudge_dirty = false;

    // internal reference to the user-created World instance
    static world_instance_reference = undefined;

    // list of entities that act as barriers
    static solidEntities = [];

    // 2026-11-12: the points around the user's body that are tested against voxel grids, for a given radius.
    // They only depend on the radius, so they're built once and reused (instead of 27 new vectors per check).
    static collisionOffsets(userRadius) {
        if (!AFrameP5._collisionOffsetCache) {
            AFrameP5._collisionOffsetCache = new Map();
        }
        let offsets = AFrameP5._collisionOffsetCache.get(userRadius);
        if (!offsets) {
            const userHeight = 1.6;
            const epsilon = 0.01;
            const diag = userRadius * 0.7071;
            offsets = [];
            // three rings (near the head, the waist and near the feet), each with a center point and 8 points around it
            // (an octagon approximates the round body better than 4 points, so the user can't slip through diagonal gaps)
            for (let y of [-epsilon, -0.8, -userHeight + epsilon]) {
                offsets.push(
                    new THREE.Vector3(0, y, 0),
                    new THREE.Vector3(userRadius, y, 0),
                    new THREE.Vector3(-userRadius, y, 0),
                    new THREE.Vector3(0, y, userRadius),
                    new THREE.Vector3(0, y, -userRadius),
                    new THREE.Vector3(diag, y, diag),
                    new THREE.Vector3(-diag, y, diag),
                    new THREE.Vector3(diag, y, -diag),
                    new THREE.Vector3(-diag, y, -diag)
                );
            }
            AFrameP5._collisionOffsetCache.set(userRadius, offsets);
        }
        return offsets;
    }

    static isColliding(pos, radius = 0.4, ignoreFeet = false) {
        const userRadius = radius;
        const userHeight = 1.6;
        const epsilon = 0.01; // tiny buffer to allow touching without intersecting
        const feetThreshold = ignoreFeet ? 0.2 : epsilon;

        // check points relative to camera (assume pos is camera eye level)
        const checkOffsets = AFrameP5.collisionOffsets(userRadius);

        // 2026-11-12: reuse the same scratch objects for every check (this runs many times per frame, and creating
        // new vectors / boxes each time causes garbage collection pauses - dropped frames in a headset)
        if (!AFrameP5._collisionScratch) {
            AFrameP5._collisionScratch = {
                box: new THREE.Box3(),
                userBox: new THREE.Box3(),
                inverse: new THREE.Matrix4(),
                point: new THREE.Vector3()
            };
        }
        const scratch = AFrameP5._collisionScratch;

        // the user's body as a box (the same for every entity, so it's computed once)
        const userBox = scratch.userBox;
        userBox.min.set(pos.x - userRadius, pos.y - userHeight + feetThreshold, pos.z - userRadius);
        userBox.max.set(pos.x + userRadius, pos.y - epsilon, pos.z + userRadius);

        for (let entity of AFrameP5.solidEntities) {
            const obj = entity.tag.object3D;

            if (!obj) continue;

            // 2026-11-22: something the user is holding moves with them, so it can't get in their way
            if (AFrameP5.grab_manager && AFrameP5.grab_manager.isHeld(entity)) continue;

            // Ensure world matrix is up to date for precise collision
            obj.updateWorldMatrix(true, false);

            // 1. AABB check for the whole entity first (efficiency)
            const box = scratch.box.setFromObject(obj);

            if (!userBox.intersectsBox(box)) continue;

            // 2. Specialized check for Voxel grids
            const voxelGrid = entity.tag.components['voxel-grid'];
            if (voxelGrid) {
                const inverseWorldMatrix = scratch.inverse.copy(obj.matrixWorld).invert();

                for (let offset of checkOffsets) {
                    // skip points below the threshold
                    if (ignoreFeet && offset.y < -userHeight + feetThreshold) continue;

                    // Apply inverse matrix to get precise local coordinate
                    let localPos = scratch.point.copy(pos).add(offset).applyMatrix4(inverseWorldMatrix);

                    if (voxelGrid.getVoxel(Math.floor(localPos.x), Math.floor(localPos.y), Math.floor(localPos.z))) {
                        return true;
                    }
                }
            } else {
                // For other entities, the AABB intersection is enough
                return true;
            }
        }
        return false;
    }


    // WORLD CLASS
    static World = class {

        constructor(id, mouseOrGaze = 'mouse') {
            console.log("A-FrameP5 v" + AFrameP5.version + (AFrameP5.devBuild ? " (dev build " + AFrameP5.devBuild + ")" : "") + " (Craig Kapp, 2017-2026)");
            console.log("Documentation: https://cs.nyu.edu/~kapp/aframep5");

            // show the development build label (development builds only)
            if (AFrameP5.devBuild) {
                AFrameP5.showDevBuildBadge();
            }

            // store a reference to the user-created World instance
            // there should be only one of these per HTML document
            AFrameP5.world_instance_reference = this;

            // 2026-11-23: remember where the mouse pointer is, for world.getPointerRay('mouse')
            let rememberMouse = function (e) {
                AFrameP5.mouse_clientX = e.clientX;
                AFrameP5.mouse_clientY = e.clientY;
            };
            window.addEventListener('pointermove', rememberMouse, true);
            window.addEventListener('pointerdown', rememberMouse, true);

            if (id == undefined) {
                id = "VRScene";
            }
            this.scene = document.getElementById(id);

            // set up our assets tag
            this.assets = this.scene.querySelector('a-assets');
            if (!this.assets) {
                this.assets = document.createElement('a-assets');
                this.scene.appendChild(this.assets);
            }

            // 2026-11-18: A-Frame's pointer sends its own 'mousedown' / 'mouseup' / 'click' events to the objects it points at
            // (and to the pointer itself, on every press). They bubble up the page, where p5 1.x would take them for extra
            // mouse clicks (mousePressed would run two or three times for one click) - so they stop at the scene.
            // (Real mouse events aren't touched.)
            for (let type of ['mousedown', 'mouseup', 'click', 'mouseenter', 'mouseleave']) {
                this.scene.addEventListener(type, function (e) {
                    if (e instanceof CustomEvent) {
                        e.stopPropagation();
                    }
                });
            }

            // set an initial background color
            this.setBackground(255, 255, 255);

            // reference the three.js scene directly
            this.threeSceneReference = this.scene.object3D;

            // set up our camera
            this.camera = new AFrameP5.Camera(mouseOrGaze, this.scene);
            this.scene.appendChild(this.camera.holder);

            // allow the use of WASD keys for navigation
            this.wasd = true;
            this.wasdFly = true;

            // setup default WASD controls (enabled, flying, acceleration of 65)
            this.setWASD({ acceleration: 65, enabled: true, fly: true });

            // set up internal key listeners
            window.addEventListener('keydown', function (e) {
                AFrameP5.keyState[e.key.toLowerCase()] = true;
            });
            window.addEventListener('keyup', function (e) {
                AFrameP5.keyState[e.key.toLowerCase()] = false;
            });

            // set up an array to hold any dynamic textures we need to be aware of
            this.dynamicTextures = {};

            // assume we are in 'loop' mode (controls whether we will take over calling 'draw' on VR headsets where requestAnimationFrame isn't supported)
            // 2026-11-12: renamed from 'this.loop', which replaced the loop() method below (world.loop() threw "not a function")
            this.loopEnabled = true;

            // control semaphores
            this.slideMode = {
                enabled: false
            };

            // heads up display (HUD) control values zzz
            this.HUD = {
                distance: -1,
                entities: []
            }

            // set up internal update loop
            this.frameCount = 0;

            // 2026-11-14: keep p5's draw() running in immersive VR (see the 'p5-draw-driver' component)
            this.scene.setAttribute('p5-draw-driver', '');
            this.setUserPositionEarly = false;
            var _this = this;
            var _interval = setInterval(function () {

                _this.frameCount++;

                // ensure that our camera is active (hack, fix later)
                _this.camera.cameraEl.setAttribute('camera', 'active: true');

                // slideToObject
                if (_this.slideMode.enabled) {
                    // nudge the camera in this direction
                    _this.camera.nudgePosition(_this.slideMode.slideXInc, _this.slideMode.slideYInc, _this.slideMode.slideZInc);

                    // mark this step
                    _this.slideMode.currentStep++;

                    // have we arrived?
                    if (_this.slideMode.currentStep >= _this.slideMode.steps) {
                        _this.slideMode.enabled = false;
                    }
                }

                // update dynamic textures, if necessary
                AFrameP5.updateDynamicTextures();

                // 2026-11-14: calling p5's 'draw' in immersive VR (where the browser stops p5's own loop) is now done by
                // the 'p5-draw-driver' component, in step with A-Frame's frames

                // setUserPositionEarly
                if (_this.setUserPositionEarly && AFrameP5.camera_semaphore) {
                    _this.setUserPosition(_this.setUserPositionEarly.x, _this.setUserPositionEarly.y, _this.setUserPositionEarly.z);
                    _this.setUserPositionEarly = false;
                }

            }, 16); // end internal update loop (recalled approx. 60 times a second)


        } // end constructor

        setWASD(v) {
            const props = [];
            if (v.acceleration) {
                this.wasdAcceleration = v.acceleration;
            }
            props.push(`acceleration: ${this.wasdAcceleration}`);
            if (v.enabled || v.enabled == false) {
                this.wasdEnabled = v.enabled;
            }
            props.push(`enabled: ${this.wasdEnabled}`);

            if (v.fly || v.fly == false) {
                this.wasdFly = v.fly;
            }
            props.push(`fly: ${this.wasdFly}`);

            this.camera.cameraEl.setAttribute('wasd-controls', props.join(';'));
        }

        setFlying(v) {
            this.setWASD({ fly: v });
        }
        getFlying() {
            return this.wasdFly;
        }
        enableWASD(v) {
            this.setWASD({ enabled: v });
        }
        setWASDAcceleration(v) {
            this.setWASD({ acceleration: v });
        }
        getWASDAcceleration() {
            return this.wasdAcceleration;
        }

        // 2026-11-12: show (true) or hide (false) the 3D models of the VR controllers - e.g. to replace them with
        // your own objects using addToController. The laser pointers and anything you've attached still show.
        setControllerModels(visible) {
            AFrameP5.controller_models_visible = visible;
            this.camera.updateControllerModels();
        }

        // 2026-11-12: change how the VR controller pointers (lasers) look. Options (all optional):
        //   hand: 'left', 'right' or 'both' (default 'both')
        //   red, green, blue: the color (0-255)
        //   thickness: 0 for the standard thin line, or the width of a thicker beam in meters (e.g. 0.005)
        //   visible: false to hide the pointer (you can still point and click), true to show it again
        setControllerPointer(opts) {
            let hands = ['left', 'right'];
            if (opts.hand == 'left' || opts.hand == 'right') {
                hands = [opts.hand];
            }
            for (let h of hands) {
                let settings = AFrameP5.pointer_settings[h];
                for (let key of ['visible', 'red', 'green', 'blue', 'thickness']) {
                    if (key in opts) {
                        settings[key] = opts[key];
                    }
                }
            }
        }

        // 2026-11-13: on desktop, dragging the mouse turns the camera - but a drag that starts on an object also
        // clicks that object. setClickOnRelease(true) waits until the mouse button is released before calling
        // clickFunction, and skips the click if the mouse was dragged more than 'tolerance' pixels (default 5).
        // VR controller clicks aren't affected (they still happen as soon as you pull the trigger).
        // Note: with this on, clickFunction and upFunction both happen when the button is released.
        setClickOnRelease(enabled = true, tolerance = 5) {
            AFrameP5.click_onRelease = enabled;
            AFrameP5.click_dragTolerance = tolerance;

            // measure how far each press moves (pointer events cover both the mouse and touch screens,
            // and arrive before the mouse / touch events that A-Frame uses for clicks)
            if (!AFrameP5.pointer_listening) {
                AFrameP5.pointer_listening = true;
                window.addEventListener('pointerdown', function (e) {
                    AFrameP5.pointer_downX = e.clientX;
                    AFrameP5.pointer_downY = e.clientY;
                    AFrameP5.pointer_dragDistance = 0;
                }, true);
                window.addEventListener('pointermove', function (e) {
                    if (e.buttons || e.pointerType == 'touch') {
                        let d = Math.hypot(e.clientX - AFrameP5.pointer_downX, e.clientY - AFrameP5.pointer_downY);
                        AFrameP5.pointer_dragDistance = Math.max(AFrameP5.pointer_dragDistance, d);
                    }
                }, true);
            }
        }

        setControllerSensitivity(s) {
            AFrameP5.controller_sensitivity = s;
        }

        setGravity(opts) {
            if (opts === false) {
                AFrameP5.gravity_enabled = false;
                AFrameP5.user_velocity_y = 0;
                AFrameP5.step_rise_remaining = 0;
                return;
            }
            AFrameP5.gravity_enabled = true;
            if ('strength' in opts) AFrameP5.gravity_strength = opts.strength;
            if ('floorY' in opts) AFrameP5.gravity_floorY = opts.floorY;
            if ('maxFallSpeed' in opts) AFrameP5.gravity_maxFallSpeed = opts.maxFallSpeed;
            // 2026-11-12: stepHeight - walking into a ledge up to this tall automatically steps the user up onto it
            if ('stepHeight' in opts) AFrameP5.gravity_stepHeight = opts.stepHeight;
        }

        // 2026-11-14: opts is optional (userJump() used to crash without it), and the default strength is now 0.12
        // (0.5 matched the old, much stronger default gravity - with the new one it would be a 24 meter jump)
        userJump(opts = {}) {
            if (AFrameP5.gravity_enabled && AFrameP5.user_is_grounded) {
                AFrameP5.user_velocity_y = opts.strength || 0.12;
                AFrameP5.user_is_grounded = false;
            }
        }

        setCreepingMode(opts) {
            AFrameP5.creeping_mode = opts;
        }

        setDebug(v) {
            AFrameP5.debug_enabled = v;
            if (v && !AFrameP5.debug_el) {
                let el = new AFrameP5.Text({
                    text: 'Gravity Debug',
                    x: 0, y: 0.5, z: -1,
                    red: 255, green: 255, blue: 0
                });
                AFrameP5.debug_el = el.tag;
                this.addToHUD(el);
            }
            else if (v && AFrameP5.debug_el) {
                // 2026-11-12: turning debug back on shows the label again
                AFrameP5.debug_el.setAttribute('visible', true);
            }
            else if (!v && AFrameP5.debug_el) {
                AFrameP5.debug_el.setAttribute('visible', false);
            }
        }

        // 2026-11-22: settings for object physics (entities with the 'physics' option - needs the physics engine script,
        // see AFrameP5.PhysicsManager). All optional:
        //   gravity: how hard things are pulled down, in meters per second per second (9.8 like on Earth, 1.6 on the
        //            Moon, 0 for space). This is separate from setGravity, which is the user's own gravity
        //   debug:   true shows a red outline around every physics shape
        //   userBody: true gives the user a body that pushes and kicks physics objects when you walk into them
        //            (collideFunctions see it as other == 'user')
        setPhysics(opts = {}) {
            let manager = AFrameP5.getPhysicsManager();
            if (manager) {
                manager.setSettings(opts);
            }
        }

        // 2026-11-22: how object physics is doing: { objects, awake, stepTime, fps } (see AFrameP5.PhysicsManager.getStats)
        getPhysicsStats() {
            let manager = AFrameP5.physics_manager;
            return manager ? manager.getStats() : { objects: 0, awake: 0, stepTime: 0, fps: 0 };
        }

        // 2026-11-22: settings for grabbing (entities with the 'grabbable' option, see AFrameP5.GrabManager). All optional:
        //   near:          grab what's within reach of your hand (default true)
        //   nearDistance:  how close "within reach" is, in meters (default 0.25)
        //   laser:         grab what your laser points at (default true)
        //   laserDistance: how far the laser reaches, in meters (default 10)
        //   hands:         'both', 'left' or 'right' (default 'both')
        //   mouse:         grab with the mouse on a desktop (default true)
        //   throwScale:    how hard things are thrown - your hand's speed is multiplied by this (default 2.5, since a
        //                  real-speed throw feels weak in VR). mouseThrowScale is the same for the mouse (default 1)
        //   maxThrowSpeed: the fastest anything can be thrown, in meters per second (default 15)
        //   highlight:     make things glow when a hand (or the mouse) could grab them (default true)
        setGrab(opts = {}) {
            AFrameP5.getGrabManager().setSettings(opts);
        }

        // 2026-11-22: the entity a hand ('left', 'right' or 'mouse') is holding, or false
        getHeldObject(hand) {
            let held = AFrameP5.grab_manager ? AFrameP5.grab_manager.held[hand] : null;
            return held ? held.entity : false;
        }

        add(entity) {
            AFrameP5.attachEntity(entity, this.scene);
        }
        addChild(entity) {
            this.add(entity);
        }
        remove(entity) {
            // 2026-11-22: drop it if it's being held, and take it out of the physics world too
            if (AFrameP5.grab_manager) {
                AFrameP5.grab_manager.remove(entity);
            }
            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.remove(entity);
            }
            this.scene.removeChild(entity.tag);
        }

        removeChild(entity) {
            this.remove(entity);
        }

        getUserPosition() {
            return {
                x: this.camera.getX(),
                y: this.camera.getY(),
                z: this.camera.getZ()
            };
        }

        // 2026-11-23: where a pointer starts and which way it points. hand is 'left' or 'right' (that controller's
        // laser - in VR only) or 'mouse' (from the camera through the mouse pointer; the middle of the view until
        // the mouse has moved, and always in 'gaze' mode). Returns { origin: { x, y, z }, direction: { x, y, z } },
        // where direction is 1 meter long, or false if that pointer isn't available. For example, to fire a ball
        // along the laser at 15 meters per second:
        //   ball.setVelocity(ray.direction.x * 15, ray.direction.y * 15, ray.direction.z * 15)
        getPointerRay(hand = 'mouse') {
            let ray = new THREE.Ray();
            let found = false;
            if (hand === 'left' || hand === 'right') {
                let el = hand === 'left' ? this.camera.leftHand : this.camera.rightHand;
                found = !!el && AFrameP5.isXRPresenting() && AFrameP5.setRayFromHand(el, ray);
            }
            else if (hand === 'mouse') {
                // in 'gaze' mode (no hands) the pointer is the reticle in the middle of the view
                let gaze = !this.camera.leftHand;
                found = AFrameP5.setRayFromMouse(this, gaze ? null : AFrameP5.mouse_clientX, gaze ? null : AFrameP5.mouse_clientY, ray);
            }
            if (!found) {
                return false;
            }
            return {
                origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z },
                direction: { x: ray.direction.x, y: ray.direction.y, z: ray.direction.z }
            };
        }

        getPointInFrontOfUser() {
            return this.camera.cursor.getWorldPosition();
        }

        setUserPosition(x, y, z) {
            this.camera.setPosition(x, y, z);

            // is this function being called before the camera has a had a chance to run its update cycle?
            // if so, store the value and have our internal update loop handle this when the camera is ready to go
            if (AFrameP5.camera_semaphore == false) {
                this.setUserPositionEarly = { x: x, y: y, z: z };
            }
        }

        getUserRotation() { // zzz
            //return { x:this.camera.rotationX*180/Math.PI, y:this.camera.rotationY*180/Math.PI, z:this.camera.rotationZ*180/Math.PI};
            return {
                x: AFrameP5.camera_rotation.x,
                y: AFrameP5.camera_rotation.y,
                z: AFrameP5.camera_rotation.z
            };
        }

        moveUserForward(d) {
            let q = new THREE.Quaternion();
            this.camera.cameraEl.object3D.getWorldQuaternion(q);
            let v = new THREE.Vector3(0, 0, -1);
            v.applyQuaternion(q);

            if (this.wasdFly) {
                this.camera.nudgePosition(v.x * d, v.y * d, v.z * d);
            } else {
                this.camera.nudgePosition(v.x * d, 0, v.z * d);
            }
        }

        moveUserBackward(d) {
            this.moveUserForward(-d);
        }

        moveUserLeft(d) {
            let q = new THREE.Quaternion();
            this.camera.cameraEl.object3D.getWorldQuaternion(q);
            let v = new THREE.Vector3(-1, 0, 0);
            v.applyQuaternion(q);

            if (this.wasdFly) {
                this.camera.nudgePosition(v.x * d, v.y * d, v.z * d);
            } else {
                this.camera.nudgePosition(v.x * d, 0, v.z * d);
            }
        }

        moveUserRight(d) {
            this.moveUserLeft(-d);
        }

        moveUserUp(d) {
            let q = new THREE.Quaternion();
            this.camera.cameraEl.object3D.getWorldQuaternion(q);
            let v = new THREE.Vector3(0, 1, 0);
            v.applyQuaternion(q);

            this.camera.nudgePosition(v.x * d, v.y * d, v.z * d);
        }

        moveUserDown(d) {
            this.moveUserUp(-d);
        }

        moveUser360(thumbX, thumbY, speed) {
            let q = new THREE.Quaternion();
            this.camera.cameraEl.object3D.getWorldQuaternion(q);

            let forward = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
            let right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);

            // project onto XZ plane
            forward.y = 0;
            forward.normalize();
            right.y = 0;
            right.normalize();

            // calculate final movement vector
            let dx = (forward.x * -thumbY + right.x * thumbX) * speed;
            let dz = (forward.z * -thumbY + right.z * thumbX) * speed;

            this.camera.nudgePosition(dx, 0, dz);
        }

        // call this every frame in draw(). speed is in meters per frame at 60fps (0.05 = 3 meters per second)
        moveUserBasedOnControllerThumbstick(hand, speed) {
            // 2026-11-14: this used to move the user once per draw(). In VR, draw() runs 60 times a second but a
            // headset can show 72-120 frames a second, so the world stood still on some frames (judder). Now it
            // just remembers the speed, and rotation-and-position-reader moves the user on every displayed frame
            if (hand == 'left' || hand == 'right') {
                AFrameP5.stick_locomotion[hand].speed = speed;
                AFrameP5.stick_locomotion[hand].lastCall = performance.now();
            }
        }

        teleportToObject(element) {
            this.setUserPosition(element.getX(), element.getY(), element.getZ());
        }

        slideToObject(element, time) {

            // only slide if we aren't already sliding
            if (this.slideMode.enabled == false) {
                // compute distance in all axes
                this.slideMode.xDistance = element.getX() - this.camera.getX();
                this.slideMode.yDistance = element.getY() - this.camera.getY();
                this.slideMode.zDistance = element.getZ() - this.camera.getZ();

                // compute necessary # of steps
                this.slideMode.steps = parseInt(time / 16);
                this.slideMode.currentStep = 0;

                // compute increments
                this.slideMode.slideXInc = this.slideMode.xDistance / this.slideMode.steps;
                this.slideMode.slideYInc = this.slideMode.yDistance / this.slideMode.steps;
                this.slideMode.slideZInc = this.slideMode.zDistance / this.slideMode.steps;

                // enter into slide mode
                this.slideMode.enabled = true;
            }
        }

        setMouseControls() {
            this.camera.setMouseControls();
        }

        setGazeControls() {
            this.camera.setGazeControls();
        }

        hideCursor() {
            this.camera.cursor.hide();
        }

        showCursor() {
            this.camera.cursor.show();
        }

        removeDefaultWorldLighting() {
            let allLights = document.querySelectorAll('a-entity[light]');
            for (let i = 0; i < allLights.length; i++) {
                try {
                    allLights[i].parentElement.removeChild(allLights[i])
                } catch (err) { }
            }
        }

        createDynamicTextureFromCreateGraphics(cg) {
            // 2026-11-12: use the graphics buffer's own canvas as the texture. This used to start a second p5 sketch
            // that copied the buffer onto another canvas every frame - but in p5 2.x that sketch starts up
            // asynchronously, so its canvas didn't exist yet when objects asked for it (the textures came out blank).
            // Using the buffer's canvas directly works the same way in p5 1.x and 2.x. Textures are still refreshed
            // regularly by AFrameP5.updateDynamicTextures.
            let canvas = cg.elt || cg.canvas;
            if (!canvas.id) {
                canvas.id = 'canvas-' + Math.random().toString(36).substr(2, 16);
            }

            // A-Frame finds the texture by its id, so the canvas has to be on the page (hidden)
            if (!canvas.isConnected) {
                canvas.style.display = 'none';
                document.body.appendChild(canvas);
            }

            this.dynamicTextures[canvas.id] = cg;
            return canvas.id;
        }

        isControllerRightTriggerDown() {
            return AFrameP5.controller_rightTriggerDown;
        }

        isControllerLeftTriggerDown() {
            return AFrameP5.controller_leftTriggerDown;
        }

        isControllerRightGripDown() {
            return AFrameP5.controller_rightGripDown;
        }

        isControllerLeftGripDown() {
            return AFrameP5.controller_leftGripDown;
        }

        isControllerAButtonDown() {
            return AFrameP5.controller_aButtonDown;
        }

        isControllerBButtonDown() {
            return AFrameP5.controller_bButtonDown;
        }

        isControllerXButtonDown() {
            return AFrameP5.controller_xButtonDown;
        }

        isControllerYButtonDown() {
            return AFrameP5.controller_yButtonDown;
        }

        // 2026-11-14: on Meta Quest controllers this is experimental (see the 'buttondown' listener in vrcontroller-lefthand)
        isControllerLeftMenuButtonDown() {
            return AFrameP5.controller_leftMenuButtonDown;
        }

        // 2026-11-14: is the thumbstick pressed in (clicked like a button)?
        isControllerRightThumbstickPressed() {
            return AFrameP5.controller_rightThumbstickPressed;
        }

        isControllerLeftThumbstickPressed() {
            return AFrameP5.controller_leftThumbstickPressed;
        }

        getControllerRightThumbstickDirection() {
            return AFrameP5.controller_rightThumbstickDirection;
        }

        getControllerLeftThumbstickDirection() {
            return AFrameP5.controller_leftThumbstickDirection;
        }

        getControllerRightThumbstickRawData() {
            return AFrameP5.controller_rightThumbstickRawData;
        }

        getControllerLeftThumbstickRawData() {
            return AFrameP5.controller_leftThumbstickRawData;
        }

        isControllerRightThumbstickMoving() {
            return AFrameP5.controller_rightThumbstickMoving;
        }

        isControllerLeftThumbstickMoving() {
            return AFrameP5.controller_leftThumbstickMoving;
        }

        noLoop() {
            this.loopEnabled = false;
            try {
                noLoop();
            } catch (err) { }
        }

        loop() {
            this.loopEnabled = true;
            // 2026-11-14: in VR the 'p5-draw-driver' calls draw, so don't start p5's own loop as well
            if (AFrameP5.isXRPresenting()) {
                AFrameP5.vr_p5WasLooping = true;
                return;
            }
            try {
                loop();
            } catch (err) { }
        }

        setBackground(r, g, b) {
            r = parseInt(r)
            g = parseInt(g)
            b = parseInt(b)
            this.scene.setAttribute('background', `color: rgb(${r}, ${g}, ${b})`);

            // 2026-11-14: remember the color so setFog can use it
            this.backgroundColor = { red: r, green: g, blue: b };
        }

        // 2026-11-14: fog makes things fade into a color as they get further away - good for atmosphere, and for
        // hiding the edge of a world (e.g. where a VoxelField creates new chunks). Options (all optional):
        //   near: how far away (in meters) the fog starts (default 10)
        //   far: how far away everything is completely hidden in the fog (default 50)
        //   red, green, blue: the fog color (default: the background color, so the horizon blends in)
        // world.setFog(false) turns the fog off again.
        setFog(opts) {
            if (opts === false) {
                this.scene.removeAttribute('fog');
                return;
            }
            opts = opts || {};
            let bg = this.backgroundColor || { red: 255, green: 255, blue: 255 };
            let r = 'red' in opts ? parseInt(opts.red) : bg.red;
            let g = 'green' in opts ? parseInt(opts.green) : bg.green;
            let b = 'blue' in opts ? parseInt(opts.blue) : bg.blue;
            this.scene.setAttribute('fog', {
                type: 'linear',
                color: `rgb(${r}, ${g}, ${b})`,
                near: 'near' in opts ? opts.near : 10,
                far: 'far' in opts ? opts.far : 50
            });
        }

        loadImage(filename, id, callback) {
            // create a new image tag
            let img = document.createElement('img');
            img.id = id;
            img.src = filename;
            img.crossOrigin = 'anonymous';

            // if we are in p5's preload() we should try and block
            // we can do this by checking if the _incrementPreload function exists
            // note: this is only available if we are using the p5.js library
            // 2026-11-12: p5 1.x keeps the running sketch in p5.instance (there's no global 'pInst', so this never
            // blocked before). Outside of preload() these p5 functions do nothing, so calling loadImage later is safe.
            // (p5 2.x has no preload() at all)
            let p5Instance = null;
            if (typeof (p5) !== 'undefined' && p5.instance) {
                p5Instance = p5.instance;
            }

            if (p5Instance && typeof (p5Instance._incrementPreload) === 'function') {
                p5Instance._incrementPreload();
            }

            // 2026-11-12: loadImage also returns a Promise, so with p5 2.x (which has no preload) you can wait for the
            // image in an async setup:   asset: await world.loadImage('tree.png', 'tree')
            // the Promise gives back the image's id (the callback still works too)
            let promise = new Promise(function (resolve, reject) {

                // set up a listener to know when the image is loaded
                img.addEventListener('load', function () {
                    if (p5Instance && typeof (p5Instance._decrementPreload) === 'function') {
                        p5Instance._decrementPreload();
                    }

                    // 2026-11-12: settle the Promise first, then run the student's callback safely
                    // (an error in the callback used to stop the Promise from ever finishing)
                    resolve(id);
                    if (callback) {
                        try {
                            callback();
                        } catch (err) {
                            console.error("Error in loadImage callback:", err);
                        }
                    }
                });

                // error listener
                img.addEventListener('error', function () {
                    console.error("AFrameP5: Error loading image " + filename);
                    if (p5Instance && typeof (p5Instance._decrementPreload) === 'function') {
                        p5Instance._decrementPreload();
                    }
                    reject(new Error("AFrameP5: Error loading image " + filename));
                });
            });

            // sketches that don't wait for the Promise shouldn't see an extra "uncaught" error (the one above is enough)
            promise.catch(function () { });

            // add to the assets tag
            this.assets.appendChild(img);

            return promise;
        }

        rotateCameraX(a) {
            this.camera.rotateX(a);
        }

        rotateCameraY(a) {
            this.camera.rotateY(a);
        }

        // 2026-11-12: snap turning (e.g. with a VR thumbstick). Call this every frame while the
        // thumbstick (or a key) is held. The camera only turns once per "push" - the stick has to
        // be released (i.e. this function stops being called for a moment) before it will snap again.
        // returns true if the camera turned on this call, false otherwise
        snapCameraY(a = 30) {
            let now = performance.now();
            let elapsed = now - AFrameP5.snap_rotation_timestamp;
            AFrameP5.snap_rotation_timestamp = now;

            // a gap of more than 150ms since the last call means the stick was released in between
            if (elapsed > 150) {
                this.camera.rotateY(a);
                return true;
            }
            return false;
        }

        rotateCameraZ(a) {
            this.camera.rotateZ(a);
        }

        addToHUD(entity, x, y, z) {
            // Defensive check for camera
            if (!this.camera || !this.camera.cameraEl) {
                console.error("AFrameP5: Cannot add to HUD, camera not initialized.");
                return;
            }

            // set the entity's position in the HUD
            if ((x || x == 0) && (y || y == 0) && (z || z == 0)) {
                entity.setPosition(x, y, z);
            }
            else if ((x || x == 0) && (y || y == 0)) {
                entity.setPosition(x, y, this.HUD.distance);
            }

            // Pause entity before reparenting to prevent A-Frame lifecycle crashes during transitions
            let wasPlaying = entity.tag.isPlaying;
            if (wasPlaying) entity.tag.pause();

            // add the entity to the HUD
            AFrameP5.attachEntity(entity, this.camera.cameraEl);

            // Resume if it was playing
            if (wasPlaying) {
                // Defer play to next tick to ensure DOM is ready
                setTimeout(() => { entity.tag.play(); }, 0);
            }

            // store a reference to this entity (if not already there)
            if (this.HUD.entities.indexOf(entity) === -1) {
                this.HUD.entities.push(entity);
            }
        }

        removeFromHUD(entity) {
            // Pause before removal
            let wasPlaying = entity.tag.isPlaying;
            if (wasPlaying) entity.tag.pause();

            // remove the entity from its current parent
            if (entity.tag && entity.tag.parentNode) {
                entity.tag.parentNode.removeChild(entity.tag);
            }

            // remove the entity from our internal reference array
            const index = this.HUD.entities.indexOf(entity);
            if (index > -1) {
                this.HUD.entities.splice(index, 1);
            }
        }

        addToController(opts) {
            // determine which controller
            let c = null;
            // 2026-11-12: attach to the hand's pointer frame, so the object lines up with the laser
            // (in 'gaze' mode there are no hands, so nothing happens - just like in earlier versions)
            let hand = null;
            if (opts.controller.toLowerCase() == 'left') {
                hand = this.camera.leftHand;
            } else if (opts.controller.toLowerCase() == 'right') {
                hand = this.camera.rightHand;
            }
            if (hand) {
                c = hand.pointerFrame || hand;
            }

            if (c && opts.entity) {
                // set position
                if (('x' in opts) && ('y' in opts) && ('z' in opts)) {
                    opts.entity.setPosition(opts.x, opts.y, opts.z);
                }

                // Pause before reparenting
                let wasPlaying = opts.entity.tag.isPlaying;
                if (wasPlaying) opts.entity.tag.pause();

                // add to controller
                AFrameP5.attachEntity(opts.entity, c);

                // 2026-11-12: mark it as held by this hand, so this hand's laser ignores it
                if (hand) {
                    opts.entity.tag.classList.add('aframep5-held-' + opts.controller.toLowerCase());
                    AFrameP5.refreshClickTargets(opts.entity.tag);
                }

                // Resume
                if (wasPlaying) {
                    setTimeout(() => { opts.entity.tag.play(); }, 0);
                }
            }
        }

        getHUDDistance() {
            return this.HUD.distance;
        }

        setHUDDistance(d) {
            this.HUD.distance = d;
            for (let entity of this.HUD.entities) {
                entity.setZ(d);
            }
        }

    }


    // CAMERA CLASS
    static Camera = class {

        constructor(mouseOrGaze, threeScene) {

            // construct a camera rig
            this.holder = document.createElement('a-entity');
            this.holder.setAttribute('position', '0 1 5');

            // construct a camera
            this.cameraEl = document.createElement('a-entity');
            this.cameraEl.setAttribute('look-controls', '');
            this.cameraEl.setAttribute('camera', 'active: true');
            this.cameraEl.setAttribute('rotation-and-position-reader', '');
            this.holder.appendChild(this.cameraEl);

            // set rotation of camera
            this.rotationX = 0;
            this.rotationY = 0;
            this.rotationZ = 0;

            // construct our cursor graphic, which will also serve as a landmark entity to move the user forward / backward
            this.cursor = new AFrameP5.Ring({
                x: 0,
                y: 0,
                z: -1.0,
                radiusInner: 0.02,
                radiusOuter: 0.03,
                side: 'double',
                red: 0,
                green: 0,
                blue: 0,
                shader: 'flat',
                opacity: 0.5
            });

            // construct additional invisible landmarks to handle left / right and up / down motion
            this.cursorLeft = new AFrameP5.Plane({
                x: -1, y: 0, z: 0,
                width: 0.1, height: 0.1,
                opacity: 0.0
            });
            this.cursorUp = new AFrameP5.Plane({
                x: 0, y: 1, z: 0,
                width: 0.1, height: 0.1,
                opacity: 0.0
            });

            // add ring indicator and other landmarks to our entity holder
            this.cameraEl.appendChild(this.cursor.tag);
            this.cameraEl.appendChild(this.cursorLeft.tag);
            this.cameraEl.appendChild(this.cursorUp.tag);

            // default to mouse controls
            if (mouseOrGaze == 'gaze') {
                this.setGazeControls();
            } else {
                this.setMouseControls(threeScene);
            }
        }

        setMouseControls(threeScene) {
            // 2026-02-06: changed from hide() to opacity 0 to ensure that the cursor entity's matrixWorld
            //this.cursor.hide();
            this.cursor.setOpacity(0);
            this.cursor.show();
            // 2026-11-12: opacity 0 alone still left the ring visible in the headset, so also stop the ring
            // from being drawn (the entity stays in the scene, so its matrixWorld keeps updating)
            this.cursor.tag.setAttribute('material', 'visible', false);

            this.cursor.tag.setAttribute('cursor', 'rayOrigin: mouse');
            this.cursor.tag.setAttribute('cursor-ray', '');
            // 2026-11-19: everything that can be pointed at is marked by AFrameP5.refreshClickTargets
            this.cursor.tag.setAttribute('raycaster', "objects: [aframep5-clickable-mouse]");

            // also set up pointers for VR controllers
            this.leftHand = document.createElement('a-entity');
            this.leftHand.setAttribute('laser-controls', 'hand: left');
            this.leftHand.setAttribute('vrcontroller-lefthand', '');
            // 2026-11-12: each hand's laser ignores the objects that hand is holding (see addToController) - otherwise
            // a held object with an interaction function would block its own hand's laser. Every clickable entity is
            // marked 'aframep5-clickable-left' and 'aframep5-clickable-right' (see AFrameP5.refreshClickTargets), and
            // holding it removes that hand's mark. (Simple selectors like these also avoid an A-Frame console warning.)
            this.leftHand.setAttribute('raycaster', 'objects: [aframep5-clickable-left]');

            this.rightHand = document.createElement('a-entity');
            this.rightHand.setAttribute('laser-controls', 'hand: right');
            this.rightHand.setAttribute('vrcontroller-righthand', '');
            this.rightHand.setAttribute('raycaster', 'objects: [aframep5-clickable-right]');

            // 2026-11-12: each hand gets a "pointer frame" that lines up with its laser (see the 'controller-pointer'
            // component). Objects attached with addToController go in here, so they point the same way as the laser.
            for (let hand of [this.leftHand, this.rightHand]) {
                hand.pointerFrame = document.createElement('a-entity');
                hand.appendChild(hand.pointerFrame);
            }
            this.leftHand.setAttribute('controller-pointer', 'hand: left');
            this.rightHand.setAttribute('controller-pointer', 'hand: right');

            let _this = this;
            threeScene.addEventListener('enter-vr', function () {
                _this.rightHand.setAttribute('cursor-ray', '');
                _this.leftHand.setAttribute('cursor-ray', '');
            });

            threeScene.addEventListener('exit-vr', function () {
                _this.rightHand.removeAttribute('cursor-ray');
                _this.leftHand.removeAttribute('cursor-ray');
            });

            // 2026-11-12: controller models load when a controller connects - apply the show / hide setting then
            this.leftHand.addEventListener('controllermodelready', function () { _this.updateControllerModels(); });
            this.rightHand.addEventListener('controllermodelready', function () { _this.updateControllerModels(); });

            this.holder.appendChild(this.leftHand);
            this.holder.appendChild(this.rightHand);
        }

        // 2026-11-12: show or hide the controller models (each hand's model is stored as its 'mesh' object)
        updateControllerModels() {
            for (let hand of [this.leftHand, this.rightHand]) {
                if (!hand) {
                    continue;
                }
                let model = hand.getObject3D('mesh');
                if (model) {
                    model.visible = AFrameP5.controller_models_visible;
                }
            }
        }

        setGazeControls() {
            // 2026-02-06: changed from hide() to opacity 0 to ensure that the cursor entity's matrixWorld
            this.cursor.tag.setAttribute('cursor', 'fuse: false');
            this.cursor.tag.setAttribute('cursor-ray', '');
            this.cursor.tag.setAttribute('raycaster', "objects: [aframep5-clickable-mouse]");
            this.cursor.show();
            this.cursor.setOpacity(0.5);
            // 2026-11-12: make sure the ring is drawn (mouse mode turns this off)
            this.cursor.tag.setAttribute('material', 'visible', true);
        }

        // 2024-11-27: updated to utilize the nudgePosition method, which hooks into the centralized object that handles all repositioning requests
        setPosition(x, y, z) {
            // compute how much of a nudge this movement involves
            let nudgeX = x - AFrameP5.camera_positionWorld.x;
            let nudgeY = y - AFrameP5.camera_positionWorld.y;
            let nudgeZ = z - AFrameP5.camera_positionWorld.z;

            this.nudgePosition(nudgeX, nudgeY, nudgeZ);
        }

        // 2024-11-27: nudging the position now updates a centralized object which will be referenced by the rotation-and-position-reader component
        // this allows for a centralized change of position, supporting multiple simultaneous key presses when implementing custom motion systems
        nudgePosition(x, y, z) {
            // update centralized object which will force the camera to update its position in its tick function
            AFrameP5.camera_nudge_values.x += x;
            AFrameP5.camera_nudge_values.y += y;
            AFrameP5.camera_nudge_values.z += z;
            AFrameP5.camera_nudge_dirty = true;
        }

        // unused
        nudgePositionOld(x, y, z) {
            // only need to update THREE.JS object
            this.holder.object3D.position.x = AFrameP5.camera_positionWorld.x + x;		// this works, but breaks when WASD is used
            this.holder.object3D.position.y = AFrameP5.camera_positionWorld.y + y;
            this.holder.object3D.position.z = AFrameP5.camera_positionWorld.z + z;

            // fix: reset camera back to its initial origin point
            this.cameraEl.object3D.position.x = 0;
            this.cameraEl.object3D.position.y = 0;
            this.cameraEl.object3D.position.z = 0;
        }

        getX() {
            return AFrameP5.camera_positionWorld.x;
        }

        getY() {
            return AFrameP5.camera_positionWorld.y;
        }

        getZ() {
            return AFrameP5.camera_positionWorld.z;
        }

        rotateX(a) {
            this.holder.object3D.rotation.x += a * Math.PI / 180;
        }

        rotateY(a) {
            this.holder.object3D.rotation.y += a * Math.PI / 180;
        }

        rotateZ(a) {
            this.holder.object3D.rotation.z += a * Math.PI / 180;
        }



    }



    // GEOMETRIC PRIMITIVES
    static Box = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'box';

            // setup geometry parameters
            if (!('width' in opts)) {
                opts.width = 1;
            }
            if (!('depth' in opts)) {
                opts.depth = 1;
            }
            if (!('height' in opts)) {
                opts.height = 1;
            }
            this.width = opts.width;
            this.height = opts.height;
            this.depth = opts.depth;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Voxel = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'voxel';

            // setup geometry parameters
            if (!('width' in opts)) {
                opts.width = 32;
            }
            if (!('height' in opts)) {
                opts.height = 32;
            }
            if (!('depth' in opts)) {
                opts.depth = 32;
            }
            this.width = opts.width;
            this.height = opts.height;
            this.depth = opts.depth;

            // set voxel-grid component
            this.tag.setAttribute('voxel-grid', `width: ${this.width}; height: ${this.height}; depth: ${this.depth}`);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);

            // queue for operations before component is ready
            this.queue = [];
            this.listening = false;
        }

        addCube(opts) {
            // opts: x, y, z, red, green, blue, asset, faces
            let x = opts.x || 0;
            let y = opts.y || 0;
            let z = opts.z || 0;
            // 2026-11-12: only use 'faces' when it's actually set - VoxelField passes faces: null / undefined for
            // single-color cubes, which used to replace the red value (cubes came out tinted cyan or pink)
            let r = opts.faces ? opts.faces : (('red' in opts) ? opts.red : 255);
            let g = ('green' in opts) ? opts.green : 255;
            let b = ('blue' in opts) ? opts.blue : 255;
            let asset = opts.asset || null;

            if (this.tag.components['voxel-grid'] && this.tag.components['voxel-grid'].voxels) {
                this.tag.components['voxel-grid'].add(x, y, z, r, g, b, asset);
            } else {
                this.queue.push({ action: 'add', args: [x, y, z, r, g, b, asset] });
                this.ensureListener();
            }
        }

        removeCube(opts) {
            let x = opts.x || 0;
            let y = opts.y || 0;
            let z = opts.z || 0;

            if (this.tag.components['voxel-grid'] && this.tag.components['voxel-grid'].voxels) {
                this.tag.components['voxel-grid'].remove(x, y, z);
            } else {
                this.queue.push({ action: 'remove', args: [x, y, z] });
                this.ensureListener();
            }
        }

        ensureListener() {
            if (!this.listening) {
                let _this = this;
                this.tag.addEventListener('componentinitialized', function (evt) {
                    if (evt.detail.name === 'voxel-grid') {
                        _this.queue.forEach(q => {
                            if (q.action === 'add') _this.tag.components['voxel-grid'].add(...q.args);
                            if (q.action === 'remove') _this.tag.components['voxel-grid'].remove(...q.args);
                        });
                        _this.queue = [];
                    }
                });
                this.listening = true;
            }
        }

    }


    static VoxelField = class {

        constructor(opts) {
            // Capture solid preference for children, but force VoxelField container to be non-solid
            // to prevent the physics engine from colliding with the field's massive bounding box.
            const wantsSolid = opts.solid || false;
            opts.solid = false;

            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // Restore solid preference for use in child chunk creation
            this.solid = wantsSolid;

            // store what kind of primitive shape this entity is
            this.prim = 'voxelField';

            // setup geometry parameters
            this.chunkSize = opts.chunkSize || 32;
            this.renderDistance = opts.renderDistance || 2;

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // chunk data storage
            this.chunkData = new Map(); // key: "cx,cy,cz", value: Map<"lx,ly,lz", {r,g,b,asset}>
            this.activeChunks = new Map(); // key: "cx,cy,cz", value: AFrameP5.Voxel instance
            this.generatedChunks = new Set(); // Keep track of chunks we have already run the generator on

            // 2026-11-14: save / load support - chunks changed by something other than the generator
            // (these are what field.save() saves), and whether the generator is running right now
            this.changedChunks = new Set();
            this.generating = false;

            // generator function
            this.generator = opts.generator || null;

            // attach ticker
            this.tag.eRef = this;
            this.tag.setAttribute('voxel-field-ticker', '');

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);

            // store reference to world
            this.world = AFrameP5.world_instance_reference;
        }

        setVoxel(x, y, z, r, g, b, asset) {
            // Handle args if passed as object
            if (typeof r === 'object' && r !== null) {
                // If it's a per-face object, it might have 'px'
                if ('px' in r || 'nx' in r || 'py' in r || 'ny' in r || 'pz' in r || 'nz' in r) {
                    // It's a per-face object, keep it as r
                } else if ('red' in r || 'r' in r || 'asset' in r) {
                    // It's a legacy uniform voxel options object
                    asset = r.asset;
                    b = r.blue || r.b;
                    g = r.green || r.g;
                    r = r.red || r.r;
                }
            }

            const { chunkKey, voxelKey, lx, ly, lz } = this.voxelKeys(x, y, z);

            // 2026-11-14: remember chunks that were changed outside of the generator (for field.save). A chunk the
            // generator hasn't made yet doesn't count - otherwise saving it would store it without its terrain
            // (cubes that code places there are placed again by setup the next time the page loads)
            if (!this.generating && (!this.generator || this.generatedChunks.has(chunkKey))) {
                this.changedChunks.add(chunkKey);
            }

            // Update Data
            if (!this.chunkData.has(chunkKey)) {
                this.chunkData.set(chunkKey, new Map());
            }
            const chunkMap = this.chunkData.get(chunkKey);

            if (r === null || r === undefined) {
                chunkMap.delete(voxelKey);
                // 2026-11-14: keep an emptied chunk if it was changed, so field.save() remembers that it's empty
                if (chunkMap.size === 0 && !this.changedChunks.has(chunkKey)) {
                    this.chunkData.delete(chunkKey);
                }
            } else if (typeof r === 'object' && r !== null && ('px' in r || 'nx' in r || 'py' in r || 'ny' in r || 'pz' in r || 'nz' in r)) {
                chunkMap.set(voxelKey, { faces: r });
            } else {
                chunkMap.set(voxelKey, { r, g, b, asset });
            }

            // Update Active Chunk if exists
            if (this.activeChunks.has(chunkKey)) {
                const chunk = this.activeChunks.get(chunkKey);
                if (r === null || r === undefined) {
                    chunk.removeCube({ x: lx, y: ly, z: lz });
                } else {
                    chunk.addCube({ x: lx, y: ly, z: lz, red: r, green: g, blue: b, asset: asset, faces: (typeof r === 'object' ? r : null) });
                }
            }
        }

        removeVoxel(x, y, z) {
            this.setVoxel(x, y, z, null);
        }

        // 2026-11-14: which chunk a position in the field is in, and where it is inside that chunk
        voxelKeys(x, y, z) {
            const cs = this.chunkSize;
            const lx = ((x % cs) + cs) % cs;
            const ly = ((y % cs) + cs) % cs;
            const lz = ((z % cs) + cs) % cs;
            return {
                chunkKey: `${Math.floor(x / cs)},${Math.floor(y / cs)},${Math.floor(z / cs)}`,
                voxelKey: `${lx},${ly},${lz}`,
                lx: lx, ly: ly, lz: lz
            };
        }

        // 2026-11-14: what is at this position in the field? Returns { red, green, blue, asset }
        // ({ faces } for a cube with different faces), or null if the space is empty
        getVoxel(x, y, z) {
            const { chunkKey, voxelKey } = this.voxelKeys(x, y, z);
            const chunkMap = this.chunkData.get(chunkKey);
            const v = chunkMap ? chunkMap.get(voxelKey) : null;
            if (!v) {
                return null;
            }
            if (v.faces) {
                return { faces: v.faces };
            }
            return { red: v.r, green: v.g, blue: v.b, asset: v.asset };
        }

        // 2026-11-14: save the field as plain data (save it with p5's storeItem or saveJSON, load it back with load).
        // By default only the chunks that were changed by something other than the generator are saved, each one
        // in full - unchanged chunks are simply made again by the generator. save({ everything: true }) saves
        // every chunk that has cubes in it.
        save(opts) {
            const everything = opts && opts.everything;
            const data = { format: 'aframep5-voxelfield', version: 1, chunkSize: this.chunkSize, chunks: {} };
            const keys = new Set(this.changedChunks);
            if (everything) {
                for (const key of this.chunkData.keys()) {
                    keys.add(key);
                }
            }
            for (const key of keys) {
                const list = [];
                const chunkMap = this.chunkData.get(key);
                if (chunkMap) {
                    for (const [vKey, v] of chunkMap) {
                        const c = vKey.split(',').map(Number);
                        if (v.faces) {
                            list.push([c[0], c[1], c[2], v.faces]);
                        } else {
                            list.push([c[0], c[1], c[2], v.r, v.g, v.b, v.asset || null]);
                        }
                    }
                }
                data.chunks[key] = list;
            }
            return data;
        }

        // 2026-11-14: load data made by save(). The loaded chunks replace whatever was there, and the generator
        // won't run for them. Chunks you can currently see are rebuilt straight away. Best called in setup: a chunk
        // being rebuilt isn't solid for a moment, so loading the chunk you're standing on during play can drop you.
        load(data) {
            if (!data || data.format !== 'aframep5-voxelfield' || !data.chunks) {
                console.warn('VoxelField.load: this is not voxel field data (make it with field.save())');
                return;
            }
            if (data.chunkSize !== this.chunkSize) {
                console.warn('VoxelField.load: the data was saved with chunkSize ' + data.chunkSize + ', but this field uses ' + this.chunkSize + ' - not loaded');
                return;
            }
            for (const key in data.chunks) {
                const chunkMap = new Map();
                for (const v of data.chunks[key]) {
                    if (v.length === 4 && v[3] && typeof v[3] === 'object') {
                        chunkMap.set(`${v[0]},${v[1]},${v[2]}`, { faces: v[3] });
                    } else {
                        chunkMap.set(`${v[0]},${v[1]},${v[2]}`, { r: v[3], g: v[4], b: v[5], asset: v[6] || undefined });
                    }
                }
                this.chunkData.set(key, chunkMap);
                this.generatedChunks.add(key);
                this.changedChunks.add(key);

                // rebuild the chunk if it's on screen (tick makes it again on the next frame)
                if (this.activeChunks.has(key)) {
                    this.removeActiveChunk(key);
                }
            }
        }

        // remove a chunk from the scene (its data is kept)
        removeActiveChunk(key) {
            const chunk = this.activeChunks.get(key);
            if (chunk.setSolid) {
                chunk.setSolid(false);
            }
            this.removeChild(chunk);
            this.activeChunks.delete(key);
        }

        tick() {
            // Get camera position in world space
            // Use consistent physics position source
            const camPos = AFrameP5.camera_positionWorld;

            // Convert to local space of the VoxelField
            // Note: object3D might not be attached to scene yet if called too early, but tick usually implies it is.
            if (!this.tag.object3D.parent) return;

            const localPos = this.tag.object3D.worldToLocal(camPos.clone());

            // Current chunk coordinates
            const cs = this.chunkSize;
            const cx = Math.floor(localPos.x / cs);
            const cy = Math.floor(localPos.y / cs);
            const cz = Math.floor(localPos.z / cs);

            const dist = this.renderDistance;

            // Identify needed chunks
            const neededChunks = new Set();
            for (let x = cx - dist; x <= cx + dist; x++) {
                for (let y = cy - dist; y <= cy + dist; y++) {
                    for (let z = cz - dist; z <= cz + dist; z++) {
                        neededChunks.add(`${x},${y},${z}`);
                    }
                }
            }

            if (AFrameP5.debug_enabled && AFrameP5.debug_el) {
                // Log chunk info periodically (every 60 frames)
                if (AFrameP5.world_instance_reference.frameCount % 60 === 0) {
                    console.log(`VoxelField: Pos(${localPos.x.toFixed(1)}, ${localPos.y.toFixed(1)}, ${localPos.z.toFixed(1)}) Chunk(${cx},${cy},${cz}) Active(${this.activeChunks.size}) Needed(${neededChunks.size})`);
                }
            }

            // Remove chunks that are no longer needed
            for (const key of Array.from(this.activeChunks.keys())) {
                if (!neededChunks.has(key)) {
                    this.removeActiveChunk(key);
                }
            }

            // Add chunks that are needed but missing
            for (const key of neededChunks) {
                // Generate chunk if new
                if (this.generator && !this.generatedChunks.has(key)) {
                    const coords = key.split(',').map(Number);
                    // 2026-11-14: cubes the generator makes don't count as changes (see save), and a mistake in
                    // the generator shouldn't stop the whole field
                    this.generating = true;
                    try {
                        this.generator(coords[0], coords[1], coords[2], this);
                    } catch (err) {
                        console.error('Error in VoxelField generator:', err);
                    }
                    this.generating = false;
                    this.generatedChunks.add(key);
                }

                if (!this.activeChunks.has(key) && this.chunkData.has(key) && this.chunkData.get(key).size > 0) {
                    // Create chunk
                    const coords = key.split(',').map(Number);
                    const chunkCX = coords[0];
                    const chunkCY = coords[1];
                    const chunkCZ = coords[2];

                    const chunk = new AFrameP5.Voxel({
                        width: cs,
                        height: cs,
                        depth: cs,
                        x: chunkCX * cs,
                        y: chunkCY * cs,
                        z: chunkCZ * cs,
                        solid: this.solid,
                        clickFunction: this.opts.clickFunction,
                        upFunction: this.opts.upFunction,
                        enterFunction: this.opts.enterFunction,
                        leaveFunction: this.opts.leaveFunction,
                        overFunction: this.opts.overFunction,
                        dragFunction: this.opts.dragFunction
                    });

                    chunk.parentField = this;

                    // 2026-11-14: which chunk this is (counted in chunks, e.g. chunk 0,0,0), for saving / loading
                    chunk.chunkX = chunkCX;
                    chunk.chunkY = chunkCY;
                    chunk.chunkZ = chunkCZ;
                    chunk.chunkId = key;

                    // Populate chunk
                    const data = this.chunkData.get(key);
                    for (const [vKey, vData] of data) {
                        const vCoords = vKey.split(',').map(Number);
                        chunk.addCube({
                            x: vCoords[0],
                            y: vCoords[1],
                            z: vCoords[2],
                            red: vData.r,
                            green: vData.g,
                            blue: vData.b,
                            asset: vData.asset,
                            faces: vData.faces
                        });
                    }

                    this.addChild(chunk);
                    this.activeChunks.set(key, chunk);
                }
            }
        }
    }


    static Light = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'light';

            // process light opts
            AFrameP5.setLight(this.opts, this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }


    }


    static Container3D = class {
        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'container';

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);

            // 2026-11-19: set click handler (containers ignored clickFunction, tickFunction etc. before). Pointing at
            // any shape inside the container counts as pointing at the container (see refreshClickTargets)
            AFrameP5.setClickHandlers(this);
        }
    }


    static OBJ = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'obj';

            // set asset id
            this.tag.setAttribute('obj-model', 'obj: #' + opts.asset + '; mtl: #' + opts.mtl);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);

            // 2026-11-12: set click handler (OBJ models didn't support clickFunction etc. before - GLTF models did)
            AFrameP5.setClickHandlers(this);
        }

    }


    static GLTF = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'gltf';

            // set asset id
            this.tag.setAttribute('gltf-model', '#' + opts.asset);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);

            // set click handler
            AFrameP5.setClickHandlers(this);
        }

    }

    static Plane = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'plane';

            // setup geometry parameters
            if (!('width' in opts)) {
                opts.width = 1;
            }
            if (!('height' in opts)) {
                opts.height = 1;
            }
            this.width = opts.width;
            this.height = opts.height;
            this.depth = "none";

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Text = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'text';

            // setup geometry parameters
            if (!('width' in opts)) {
                opts.width = 1;
            }
            if (!('height' in opts)) {
                opts.height = 1;
            }
            this.width = opts.width;
            this.height = opts.height;
            this.depth = "none";

            // set text specific settings
            AFrameP5.setTextOptions(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }
    }


    static Sphere = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'sphere';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            if (!('segmentsWidth' in opts)) {
                opts.segmentsWidth = 18;
            }
            this.segmentsWidth = opts.segmentsWidth;

            if (!('segmentsHeight' in opts)) {
                opts.segmentsHeight = 36;
            }
            this.segmentsHeight = opts.segmentsHeight;

            if (!('phiStart' in opts)) {
                opts.phiStart = 0;
            }
            this.phiStart = opts.phiStart;

            if (!('phiLength' in opts)) {
                opts.phiLength = 360;
            }
            this.phiLength = opts.phiLength;

            if (!('thetaStart' in opts)) {
                opts.thetaStart = 0;
            }
            this.thetaStart = opts.thetaStart;

            if (!('thetaLength' in opts)) {
                opts.thetaLength = 360;
            }
            this.thetaLength = opts.thetaLength;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }

    static Sky = class {

        constructor(opts) {

            // store desired options
            if (opts == undefined) {
                opts = {};
            }
            this.opts = opts;

            // create a tag for this entity
            this.tag = document.createElement('a-sky');
            this.tag.id = 'id-' + Math.random().toString(36).substr(2, 16);
            this.id = this.tag.id;

            // store what kind of primitive shape this entity is
            this.prim = 'sky';

            // setup geometry parameters
            if (!('radius' in this.opts)) {
                this.opts.radius = 500;
            }
            this.radius = this.opts.radius;

            // setup material parameters
            if (!('asset' in this.opts)) {
                this.opts.asset = '';
            }
            this.asset = this.opts.asset;

            // dynamic textures
            if ('dynamicTexture' in opts && opts.dynamicTexture == true) {
                this.dynamicTexture = this.opts.dynamicTexture;

                if ('dynamicTextureWidth' in opts) {
                    this.dynamicTextureWidth = opts.dynamicTextureWidth;
                } else {
                    this.dynamicTextureWidth = 0;
                }

                // 2026-11-12: check for the height option (this used to check for 'dynamicTextureWidth')
                if ('dynamicTextureHeight' in opts) {
                    this.dynamicTextureHeight = opts.dynamicTextureHeight;
                } else {
                    this.dynamicTextureHeight = 0;
                }

                AFrameP5.registerDynamicTexture(this);
            } else {
                this.dynamicTexture = false;
            }

            // setup getters & setters
            this.getRadius = function () {
                if ('radius' in this) {
                    return this.radius;
                }
                return 'none';
            }

            this.setRadius = function (r) {
                if ('radius' in this) {
                    this.radius = r;
                    AFrameP5.processSkyChanges(this);
                }
            }

            this.changeRadius = function (r) {
                if ('radius' in this) {
                    this.radius += r;
                    AFrameP5.processSkyChanges(this);
                }
            }

            this.getAsset = function () {
                if ('asset' in this) {
                    return this.asset;
                }
                return "none";
            }
            this.setAsset = function (v) {
                if ('asset' in this) {
                    this.asset = v;
                    AFrameP5.processSkyChanges(this);
                }
            }

            // update texture (for canvas textures)
            this.updateTexture = function () {
                try {
                    this.tag.object3DMap.mesh.material.map.needsUpdate = true;
                } catch (e) { }
            }

            // setup tag with initial values
            AFrameP5.processSkyChanges(this);
        }

    }


    static Dodecahedron = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'dodecahedron';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Octahedron = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'octahedron';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }

    static Tetrahedron = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'tetrahedron';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Circle = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'circle';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            if (!('segments' in opts)) {
                opts.segments = 32;
            }
            this.segments = opts.segments;

            if (!('thetaStart' in opts)) {
                opts.thetaStart = 0;
            }
            this.thetaStart = opts.thetaStart;

            if (!('thetaLength' in opts)) {
                opts.thetaLength = 360;
            }
            this.thetaLength = opts.thetaLength;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Cone = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'cone';

            // setup geometry parameters
            if (!('height' in opts)) {
                opts.height = 2;
            }
            this.height = opts.height;

            if (!('openEnded' in opts)) {
                opts.openEnded = false;
            }
            this.openEnded = opts.openEnded;

            if (!('radiusBottom' in opts)) {
                opts.radiusBottom = 1;
            }
            this.radiusBottom = opts.radiusBottom;

            if (!('radiusTop' in opts)) {
                opts.radiusTop = 1;
            }
            this.radiusTop = opts.radiusTop;

            if (!('segmentsRadial' in opts)) {
                opts.segmentsRadial = 36;
            }
            this.segmentsRadial = opts.segmentsRadial;

            if (!('segmentsHeight' in opts)) {
                opts.segmentsHeight = 18;
            }
            this.segmentsHeight = opts.segmentsHeight;

            if (!('thetaStart' in opts)) {
                opts.thetaStart = 0;
            }
            this.thetaStart = opts.thetaStart;

            if (!('thetaLength' in opts)) {
                opts.thetaLength = 360;
            }
            this.thetaLength = opts.thetaLength;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static Cylinder = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'cylinder';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            if (!('height' in opts)) {
                opts.height = 2;
            }
            this.height = opts.height;

            if (!('segmentsRadial' in opts)) {
                opts.segmentsRadial = 36;
            }
            this.segmentsRadial = opts.segmentsRadial;

            if (!('segmentsHeight' in opts)) {
                opts.segmentsHeight = 18;
            }
            this.segmentsHeight = opts.segmentsHeight;

            if (!('openEnded' in opts)) {
                opts.openEnded = false;
            }
            this.openEnded = opts.openEnded;

            if (!('thetaStart' in opts)) {
                opts.thetaStart = 0;
            }
            this.thetaStart = opts.thetaStart;

            if (!('thetaLength' in opts)) {
                opts.thetaLength = 360;
            }
            this.thetaLength = opts.thetaLength;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }
    }


    static Ring = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'ring';

            // setup geometry parameters
            if (!('radiusInner' in opts)) {
                opts.radiusInner = 0.5;
            }
            this.radiusInner = opts.radiusInner;

            if (!('radiusOuter' in opts)) {
                opts.radiusOuter = 1;
            }
            this.radiusOuter = opts.radiusOuter;

            if (!('segmentsTheta' in opts)) {
                opts.segmentsTheta = 32;
            }
            this.segmentsTheta = opts.segmentsTheta;

            if (!('segmentsPhi' in opts)) {
                opts.segmentsPhi = 8;
            }
            this.segmentsPhi = opts.segmentsPhi;

            if (!('thetaStart' in opts)) {
                opts.thetaStart = 0;
            }
            this.thetaStart = opts.thetaStart;

            if (!('thetaLength' in opts)) {
                opts.thetaLength = 360;
            }
            this.thetaLength = opts.thetaLength;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }


    }



    static Torus = class {
        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'torus';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            if (!('radiusTubular' in opts)) {
                opts.radiusTubular = 0.2;
            }
            this.radiusTubular = opts.radiusTubular;

            if (!('segmentsRadial' in opts)) {
                opts.segmentsRadial = 36;
            }
            this.segmentsRadial = opts.segmentsRadial;

            if (!('segmentsTubular' in opts)) {
                opts.segmentsTubular = 32;
            }
            this.segmentsTubular = opts.segmentsTubular;

            if (!('arc' in opts)) {
                opts.arc = 360;
            }
            this.arc = opts.arc;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }


    }


    static TorusKnot = class {

        constructor(opts) {
            // store desired options
            AFrameP5.setEntityOptions(opts, this);

            // store what kind of primitive shape this entity is
            this.prim = 'torusKnot';

            // setup geometry parameters
            if (!('radius' in opts)) {
                opts.radius = 1;
            }
            this.radius = opts.radius;

            if (!('radiusTubular' in opts)) {
                opts.radiusTubular = 0.2;
            }
            this.radiusTubular = opts.radiusTubular;

            if (!('segmentsRadial' in opts)) {
                opts.segmentsRadial = 36;
            }
            this.segmentsRadial = opts.segmentsRadial;

            if (!('segmentsTubular' in opts)) {
                opts.segmentsTubular = 32;
            }
            this.segmentsTubular = opts.segmentsTubular;

            if (!('p' in opts)) {
                opts.p = 2;
            }
            this.p = opts.p;

            if (!('q' in opts)) {
                opts.q = 3;
            }
            this.q = opts.q;

            // set geometry
            AFrameP5.setGeometry(this);

            // set material
            AFrameP5.processMaterial(this);
            AFrameP5.setMaterial(this);

            // set scale
            AFrameP5.setScale(this.opts, this);

            // set position
            AFrameP5.setPosition(this.opts, this);

            // set rotation
            AFrameP5.setRotation(this.opts, this);

            // set visibility
            AFrameP5.setVisibility(this.opts, this);

            // set click handler
            AFrameP5.setClickHandlers(this);

            // init common setters / getters
            AFrameP5.initializerSettersAndGetters(this);
        }

    }


    static processSkyChanges(entity) {
        entity.tag.setAttribute('radius', entity.radius);
        entity.tag.setAttribute('src', '#' + entity.asset)
    }


    static setTextOptions(entity) {

        if ('text' in entity.opts) {
            entity.text = entity.opts.text;
        } else {
            entity.text = '';
        }

        if ('red' in entity.opts) {
            entity.red = entity.opts.red;
        } else {
            entity.red = 128;
        }

        if ('green' in entity.opts) {
            entity.green = entity.opts.green;
        } else {
            entity.green = 128;
        }

        if ('blue' in entity.opts) {
            entity.blue = entity.opts.blue;
        } else {
            entity.blue = 128;
        }

        if ('textAlign' in entity.opts) {
            entity.textAlign = entity.opts.textAlign;
        } else {
            entity.textAlign = 'center';
        }

        if ('font' in entity.opts) {
            entity.font = entity.opts.font;
        } else {
            entity.font = 'roboto';
        }

        if ('side' in entity.opts) {
            entity.side = entity.opts.side;
        } else {
            entity.side = 'double';
        }

        if ('opacity' in entity.opts) {
            entity.opacity = entity.opts.opacity;
        } else {
            entity.opacity = 1.0;
        }



        entity.setText = function (t) {
            this.text = t;
            AFrameP5.processTextChanges(this);
        }

        entity.setColor = function (r, g, b) {
            if ('red' in this && 'green' in this && 'blue' in this) {
                this.red = parseInt(r);
                this.green = parseInt(g);
                this.blue = parseInt(b);

                AFrameP5.processTextChanges(this);
            }
        }

        entity.setRed = function (r) {
            if ('red' in this) {
                this.red = parseInt(r);
                AFrameP5.processTextChanges(this);
            }
        }

        entity.setGreen = function (g) {
            if ('green' in this) {
                this.green = parseInt(g);
                AFrameP5.processTextChanges(this);
            }
        }

        entity.setBlue = function (b) {
            if ('blue' in this) {
                this.blue = parseInt(b);
                AFrameP5.processTextChanges(this);
            }
        }

        entity.getRed = function () {
            if ('red' in this) {
                return this.red;
            }
            return "none";
        }

        entity.getGreen = function () {
            if ('green' in this) {
                return this.green;
            }
            return "none";
        }

        entity.getBlue = function () {
            if ('blue' in this) {
                return this.blue;
            }
            return "none";
        }

        entity.getOpacity = function () {
            if ('opacity' in this) {
                return this.opacity;
            }
            return "none";
        }
        entity.setOpacity = function (v) {
            if ('opacity' in this) {
                this.opacity = v;
                AFrameP5.processTextChanges(this);
            }
        }

        entity.getSide = function () {
            if ('side' in this) {
                return this.side;
            }
            return "none";
        }
        entity.setSide = function (v) {
            if ('side' in this) {
                this.side = v;
                AFrameP5.processTextChanges(this);
            }
        }

        entity.getFont = function () {
            if ('font' in this) {
                return this.font;
            }
            return "none";
        }
        entity.setFont = function (v) {
            if ('font' in this) {
                this.font = v;
                AFrameP5.processTextChanges(this);
            }
        }

        entity.setTextAlign = function (t) {
            this.textAlign = t;
            AFrameP5.processTextChanges(this);
        }

        entity.getText = function () {
            return this.text;
        }

        entity.getTextAlign = function () {
            return this.textAlign;
        }

        entity.lookAt = function (otherEntity) {
            this.tag.object3D.lookAt(otherEntity.tag.object3D.position);
        }

        AFrameP5.processTextChanges(entity);
    }

    static processTextChanges(entity) {
        entity.tag.setAttribute('text', `value: ${entity.text}; color: rgb(${entity.red}, ${entity.green}, ${entity.blue}); align: ${entity.textAlign}; font: ${entity.font}; side: ${entity.side}; opacity: ${entity.opacity};`);
    }

    static setClickHandlers(entity) {
        if ('clickFunction' in entity.opts) {
            entity.clickFunction = entity.opts.clickFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        if ('upFunction' in entity.opts) {
            entity.upFunction = entity.opts.upFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        if ('enterFunction' in entity.opts) {
            entity.enterFunction = entity.opts.enterFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        if ('leaveFunction' in entity.opts) {
            entity.leaveFunction = entity.opts.leaveFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        if ('overFunction' in entity.opts) {
            entity.overFunction = entity.opts.overFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        // 2026-11-13: runs every frame while a press that started on this entity is held down
        if ('dragFunction' in entity.opts) {
            entity.dragFunction = entity.opts.dragFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }
        if ('tickFunction' in entity.opts) {
            entity.tickFunction = entity.opts.tickFunction;
            entity.tag.eRef = entity;
            entity.tag.setAttribute('generic-interaction-handler', '');
        }

        // 2026-11-12: mark it as something the VR controller lasers can point at
        if (entity.tag.hasAttribute('generic-interaction-handler')) {
            // 2026-11-19: a Container3D has no shape of its own, so the shapes inside it get pointed at instead
            // (the pointer's events then bubble up to the container)
            if (entity.prim === 'container') {
                entity.tag.setAttribute('aframep5-clickable-group', '');
            }
            AFrameP5.refreshClickTargets(entity.tag);
        }
    }

    // 2026-11-13: dragFunction - a press on an entity with a dragFunction starts a drag that lasts until the
    // button is released. While the mouse (or a finger on a touch screen) is dragging, it doesn't turn the camera.
    static startDrag(el, hand) {
        if (!(hand in AFrameP5.drag_entities)) {
            return;
        }
        AFrameP5.drag_entities[hand] = el;
        AFrameP5.drag_previous[hand] = null;
        if (hand == 'mouse') {
            AFrameP5.pauseMouseLook();

            // safety net: end the drag when the button is released, even if the entity was removed in the meantime
            // (normally the entity's 'mouseup' listener ends it)
            let release = function () {
                window.removeEventListener('mouseup', release);
                window.removeEventListener('touchend', release);
                AFrameP5.endDrag(el, 'mouse');
            };
            window.addEventListener('mouseup', release);
            window.addEventListener('touchend', release);
        }
    }

    // 2026-11-14: end whatever drag this hand has going (used when a VR trigger is released)
    static endDragForHand(hand) {
        if (AFrameP5.drag_entities[hand]) {
            AFrameP5.endDrag(AFrameP5.drag_entities[hand], hand);
        }
    }

    // 2026-11-14: end the drag of one hand ('mouse', 'left' or 'right') if it's dragging on this entity
    static endDrag(el, hand) {
        if (AFrameP5.drag_entities[hand] !== el) {
            return;
        }
        AFrameP5.drag_entities[hand] = null;
        AFrameP5.drag_previous[hand] = null;
        if (hand == 'mouse') {
            AFrameP5.resumeMouseLook();
        }
    }

    // stop the mouse / touch screen from turning the camera (A-Frame's look-controls) while dragging, and put the
    // camera's own settings back afterwards (2026-11-14: so a sketch that turned them off keeps them off)
    static drag_lookBefore = null;

    static pauseMouseLook() {
        let world = AFrameP5.world_instance_reference;
        if (!world || !world.camera || !world.camera.cameraEl || AFrameP5.drag_lookBefore) {
            return;
        }
        let lc = world.camera.cameraEl.getAttribute('look-controls') || {};
        AFrameP5.drag_lookBefore = { enabled: lc.enabled !== false, touchEnabled: lc.touchEnabled !== false };
        world.camera.cameraEl.setAttribute('look-controls', { enabled: false, touchEnabled: false });
    }

    static resumeMouseLook() {
        let world = AFrameP5.world_instance_reference;
        if (!world || !world.camera || !world.camera.cameraEl || !AFrameP5.drag_lookBefore) {
            return;
        }
        world.camera.cameraEl.setAttribute('look-controls', AFrameP5.drag_lookBefore);
        AFrameP5.drag_lookBefore = null;
    }

    // 2026-11-14: was p5's own loop running when the VR session started? (see 'p5-draw-driver')
    static vr_p5WasLooping = true;

    // 2026-11-23: point a THREE.Ray along a hand's laser (the hand's own raycaster, or its pointer frame).
    // Returns false if the hand has neither (used by world.getPointerRay and grabbing)
    static setRayFromHand(hand, ray) {
        let rc = hand.components.raycaster;
        if (rc && rc.raycaster) {
            ray.copy(rc.raycaster.ray);
        }
        else if (hand.pointerFrame) {
            hand.pointerFrame.object3D.updateWorldMatrix(true, false);
            let m = hand.pointerFrame.object3D.matrixWorld;
            ray.origin.setFromMatrixPosition(m);
            ray.direction.set(0, 0, -1).transformDirection(m);
        }
        else {
            return false;
        }
        return true;
    }

    // 2026-11-23: point a THREE.Ray from the camera through a spot on the page (clientX, clientY), or through the
    // middle of the view if they're null. Returns false if the scene isn't ready yet
    static setRayFromMouse(world, clientX, clientY, ray) {
        let canvas = world.scene.canvas;
        let camera = world.scene.camera;
        if (!canvas || !camera) {
            return false;
        }
        let ndc = new THREE.Vector2(0, 0);
        if (clientX !== null && clientY !== null) {
            let rect = canvas.getBoundingClientRect();
            ndc.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
        }
        let raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(ndc, camera);
        ray.copy(raycaster.ray);
        return true;
    }

    // is an immersive VR (or AR) session running right now?
    static isXRPresenting() {
        let world = AFrameP5.world_instance_reference;
        let renderer = world && world.scene && world.scene.renderer;
        return !!(renderer && renderer.xr && renderer.xr.isPresenting);
    }

    // p5 only updates deltaTime and frameRate() in its own loop, not when draw() is called with redraw() -
    // so update them here before the 'p5-draw-driver' calls draw()
    static updateP5FrameTiming() {
        let inst = (typeof p5 !== 'undefined') ? p5.instance : null;
        if (!inst) {
            return;
        }
        let now = performance.now();
        let dt = now - (inst._lastRealFrameTime || now);
        inst._lastRealFrameTime = now;
        if (dt <= 0) {
            return;
        }
        if (typeof inst._setProperty === 'function') {
            inst._setProperty('deltaTime', dt);    // p5 1.x
        }
        else {
            inst.deltaTime = dt;                    // p5 2.x
        }
        inst._frameRate = 1000 / dt;
    }

    // 2026-11-14: VR controllers send "phantom" presses and releases: pressing or releasing one trigger also makes the
    // other hand's pointer send a press or release. A real press from a hand comes right after its trigger goes down,
    // and a real release only happens when its trigger is up. (The mouse and tracked hands don't have this problem.)
    static isPhantomPress(hand, cursorEl) {
        if ((hand !== 'left' && hand !== 'right') || AFrameP5.isTrackedHand(cursorEl)) {
            return false;
        }
        let down = hand === 'left' ? AFrameP5.controller_leftTriggerDown : AFrameP5.controller_rightTriggerDown;
        let downTime = hand === 'left' ? AFrameP5.controller_leftTriggerDownTime : AFrameP5.controller_rightTriggerDownTime;
        return !down || performance.now() - downTime > 150;
    }

    // (a release that arrives while its trigger still reads as held is held back for a moment, see generic-interaction-handler)
    static isPhantomRelease(hand, cursorEl) {
        if ((hand !== 'left' && hand !== 'right') || AFrameP5.isTrackedHand(cursorEl)) {
            return false;
        }
        return hand === 'left' ? AFrameP5.controller_leftTriggerDown : AFrameP5.controller_rightTriggerDown;
    }

    // 2026-11-14: is this pointer a tracked hand (hand tracking) rather than a controller? WebXR only gives an
    // input source a 'hand' when it's a tracked hand
    static isTrackedHand(cursorEl) {
        let tracked = cursorEl && cursorEl.components && cursorEl.components['tracked-controls'];
        return !!(tracked && tracked.controller && tracked.controller.hand);
    }

    // 2026-11-12: mark an element (and anything clickable inside it) with 'aframep5-clickable-left' and
    // 'aframep5-clickable-right', which the two VR controller lasers look for - except that something held in a hand
    // (see addToController) doesn't get that hand's mark, so it can't block that hand's own laser
    // 2026-11-19: also 'aframep5-clickable-mouse' for the mouse / gaze cursor. Everything inside a Container3D with
    // interaction functions is clickable too, and an element that isn't clickable any more (e.g. a shape taken out
    // of such a container) loses its marks.
    static refreshClickTargets(el) {
        let heldBy = null;
        if (el.closest('.aframep5-held-left')) {
            heldBy = 'left';
        }
        else if (el.closest('.aframep5-held-right')) {
            heldBy = 'right';
        }
        let targets = [el].concat(Array.from(el.querySelectorAll('a-entity')));
        for (let t of targets) {
            let clickable = t.hasAttribute('generic-interaction-handler') ||
                (t.parentElement !== null && t.parentElement.closest('[aframep5-clickable-group]') !== null);
            for (let marker of ['mouse', 'left', 'right']) {
                let wanted = clickable && marker !== heldBy;
                if (wanted && !t.hasAttribute('aframep5-clickable-' + marker)) {
                    t.setAttribute('aframep5-clickable-' + marker, '');
                }
                else if (!wanted && t.hasAttribute('aframep5-clickable-' + marker)) {
                    t.removeAttribute('aframep5-clickable-' + marker);
                }
            }
        }
    }

    // 2026-11-19: where a pointer's ray hits an entity or any shape inside it (the nearest hit). A-Frame's own
    // raycaster.getIntersection(el) only looks at the entity's own shape, and a Container3D has none.
    static getIntersectionWithin(raycaster, el) {
        if (!raycaster) {
            return null;
        }
        for (let intersection of raycaster.intersections) {
            let hitEl = intersection.object.el;
            if (hitEl && el.contains(hitEl)) {
                return intersection;
            }
        }
        return null;
    }


    static setEntityOptions(opts, entity) {
        // store desired options
        if (opts == undefined) {
            opts = {};
        }
        entity.opts = opts;

        // create a tag for this entity
        entity.tag = document.createElement('a-entity');
        entity.tag.id = 'id-' + Math.random().toString(36).substr(2, 16);
        entity.id = entity.tag.id;

        // setup a "children" array
        entity.children = [];

        // setup a "customData" object for storing custom data
        if (opts.customData) {
            entity.customData = opts.customData;
        }
        else {
            entity.customData = {};
        }

        // 2026-11-22: physics for objects - 'static' (floors, walls), 'dynamic' (falls, bounces, can be pushed) or
        // 'kinematic' (moved by your code, pushes things).
        // Needs the physics engine script, see AFrameP5.PhysicsManager
        entity.physics = opts.physics || false;
        // collideFunction(entity, other, hit): called when this physics object hits something
        if (opts.collideFunction) {
            entity.collideFunction = opts.collideFunction;
        }

        // 2026-11-22: grabbing with the VR grip buttons (or the mouse): true, or options such as { snap: 'angled' }
        // (see AFrameP5.GrabManager). Works with or without physics
        entity.grabbable = opts.grabbable || false;
        // grabFunction(entity, hand) and releaseFunction(entity, hand, velocity): called when it's picked up / let go
        if (opts.grabFunction) {
            entity.grabFunction = opts.grabFunction;
        }
        if (opts.releaseFunction) {
            entity.releaseFunction = opts.releaseFunction;
        }

        // collision support (the user can't walk through solid entities). 2026-11-22: static physics objects are solid
        // unless they say solid: false (or are sensors), so a wall the balls bounce off stops the user too
        entity.solid = 'solid' in opts ? !!opts.solid : (entity.physics === 'static' && !opts.sensor);
        if (entity.solid) {
            AFrameP5.solidEntities.push(entity);
        }
    }


    static setGeometry(entity) {
        if (entity.prim == 'sphere') {
            entity.tag.setAttribute('geometry', 'primitive: sphere; radius: ' + entity.radius + '; segmentsWidth: ' + entity.segmentsWidth + '; segmentsHeight: ' + entity.segmentsHeight + '; phiStart: ' + entity.phiStart + '; phiLength: ' + entity.phiLength + '; thetaStart: ' + entity.thetaStart + '; thetaLength: ' + entity.thetaLength);
        } else if (entity.prim == 'circle') {
            entity.tag.setAttribute('geometry', 'primitive: circle; radius: ' + entity.radius + '; segments: ' + entity.segments + '; thetaStart: ' + entity.thetaStart + '; thetaLength: ' + entity.thetaLength);
        } else if (entity.prim == 'ring') {
            entity.tag.setAttribute('geometry', 'primitive: ring; radiusInner: ' + entity.radiusInner + '; radiusOuter: ' + entity.radiusOuter + '; segmentsTheta: ' + entity.segmentsTheta + '; segmentsPhi: ' + entity.segmentsPhi + '; thetaStart: ' + entity.thetaStart + '; thetaLength: ' + entity.thetaLength);
        } else if (entity.prim == 'cone') {
            entity.tag.setAttribute('geometry', 'primitive: cone; height: ' + entity.height + '; openEnded: ' + entity.openEnded + '; radiusBottom: ' + entity.radiusBottom + '; radiusTop: ' + entity.radiusTop + '; segmentsRadial: ' + entity.segmentsRadial + '; segmentsHeight: ' + entity.segmentsHeight + '; thetaStart: ' + entity.thetaStart + '; thetaLength: ' + entity.thetaLength);
        } else if (entity.prim == 'torus') {
            entity.tag.setAttribute('geometry', 'primitive: torus; radius: ' + entity.radius + '; radiusTubular: ' + entity.radiusTubular + '; segmentsRadial: ' + entity.segmentsRadial + '; segmentsTubular: ' + entity.segmentsTubular + '; arc: ' + entity.arc);
        } else if (entity.prim == 'torusKnot') {
            entity.tag.setAttribute('geometry', 'primitive: torusKnot; radius: ' + entity.radius + '; radiusTubular: ' + entity.radiusTubular + '; segmentsRadial: ' + entity.segmentsRadial + '; segmentsTubular: ' + entity.segmentsTubular + '; p: ' + entity.p + '; q: ' + entity.q);
        } else if (entity.prim == 'cylinder') {
            entity.tag.setAttribute('geometry', 'primitive: cylinder; radius: ' + entity.radius + '; height: ' + entity.height + '; openEnded: ' + entity.openEnded + '; segmentsRadial: ' + entity.segmentsRadial + '; segmentsHeight: ' + entity.segmentsHeight + '; thetaStart: ' + entity.thetaStart + '; thetaLength: ' + entity.thetaLength);
        } else if (entity.prim == 'box') {
            entity.tag.setAttribute('geometry', 'primitive: box; depth: ' + entity.depth + '; height: ' + entity.height + '; width: ' + entity.width);
        } else if (entity.prim == 'plane') {
            entity.tag.setAttribute('geometry', 'primitive: plane; height: ' + entity.height + '; width: ' + entity.width);
        } else if (entity.prim == 'octahedron' || entity.prim == 'tetrahedron' || entity.prim == 'dodecahedron') {
            entity.tag.setAttribute('geometry', 'primitive: ' + entity.prim + '; radius: ' + entity.radius);
        }
    }


    static processMaterial(entity) {
        // handle common attributes
        var opts = entity.opts;

        if (!('opacity' in opts)) {
            opts.opacity = 1.0;
        }
        entity.opacity = opts.opacity;

        if (!('transparent' in opts)) {
            opts.transparent = false;
        }
        entity.transparent = opts.transparent;

        // 2026-11-12: alphaTest - pixels that are less opaque than this (0 to 1) are not drawn at all. Use it for
        // cut-out images like trees (e.g. alphaTest: 0.5): otherwise the see-through parts of a PNG can hide
        // whatever is behind them. 0 (the default) turns it off.
        if (!('alphaTest' in opts)) {
            opts.alphaTest = 0;
        }
        entity.alphaTest = opts.alphaTest;

        if (!('shader' in opts)) {
            opts.shader = 'standard';
        }
        entity.shader = opts.shader;

        if (!('side' in opts)) {
            opts.side = 'front';
        }
        entity.side = opts.side;

        // 2026-11-12: default changed from 0.1 to 0 (A-Frame's default) now that metalness is actually applied,
        // so that objects that don't set it look exactly the same as before
        if (!('metalness' in opts)) {
            opts.metalness = 0;
        }
        entity.metalness = opts.metalness;

        if (!('roughness' in opts)) {
            opts.roughness = 0.5;
        }
        entity.roughness = opts.roughness;

        if (!('repeatX' in opts)) {
            opts.repeatX = 1;
        }
        entity.repeatX = opts.repeatX;

        if (!('repeatY' in opts)) {
            opts.repeatY = 1;
        }
        entity.repeatY = opts.repeatY;

        // set color values
        if ('red' in opts) {
            entity.red = parseInt(opts.red);
        } else {
            entity.red = 255;
        }
        if ('green' in opts) {
            entity.green = parseInt(opts.green);
        } else {
            entity.green = 255;
        }
        if ('blue' in opts) {
            entity.blue = parseInt(opts.blue);
        } else {
            entity.blue = 255;
        }

        if ('asset' in opts) {
            entity.asset = opts.asset;
        } else {
            entity.asset = 'None';
        }


        // dynamic textures
        if ('dynamicTexture' in opts && opts.dynamicTexture == true) {
            entity.dynamicTexture = entity.opts.dynamicTexture;

            if ('dynamicTextureWidth' in opts) {
                entity.dynamicTextureWidth = opts.dynamicTextureWidth;
            } else {
                entity.dynamicTextureWidth = 0;
            }

            // 2026-11-12: check for the height option (this used to check for 'dynamicTextureWidth')
            if ('dynamicTextureHeight' in opts) {
                entity.dynamicTextureHeight = opts.dynamicTextureHeight;
            } else {
                entity.dynamicTextureHeight = 0;
            }

            AFrameP5.registerDynamicTexture(entity);
        } else {
            entity.dynamicTexture = false;
        }

    }

    static setMaterial(entity) {
        // 2026-11-12: include metalness / roughness (they were stored but never applied). Only the standard shader
        // supports them - the flat shader would print a warning about unknown properties.
        let surface = '';
        if (entity.shader != 'flat' && 'metalness' in entity && 'roughness' in entity) {
            surface = '; metalness: ' + entity.metalness + '; roughness: ' + entity.roughness;
        }

        // 2026-11-12: alphaTest (see processMaterial)
        if ('alphaTest' in entity) {
            surface += '; alphaTest: ' + entity.alphaTest;
        }

        // set tag
        if (entity.asset == 'None') {
            entity.tag.setAttribute('material', 'src:; opacity: ' + entity.opacity + '; transparent: ' + entity.transparent + '; shader: ' + entity.shader + '; side: ' + entity.side + '; repeat: ' + entity.repeatX + " " + entity.repeatY + '; color: rgb(' + entity.red + ',' + entity.green + ',' + entity.blue + ')' + surface);
        } else {
            entity.tag.setAttribute('material', 'opacity: ' + entity.opacity + '; transparent: ' + entity.transparent + '; shader: ' + entity.shader + '; side: ' + entity.side + '; src: #' + entity.asset + '; repeat: ' + entity.repeatX + " " + entity.repeatY + '; color: rgb(' + entity.red + ',' + entity.green + ',' + entity.blue + ')' + surface);
        }

    }



    static setLight(opts, entity) {
        if (!('color' in opts)) {
            opts.color = '#fff';
        }
        if (!('intensity' in opts)) {
            opts.intensity = 1.0;
        }
        if (!('type' in opts)) {
            opts.type = 'directional';
        }
        if (!('groundColor' in opts)) {
            opts.groundColor = '#fff';
        }
        if (!('decay' in opts)) {
            opts.decay = 1.0;
        }
        if (!('distance' in opts)) {
            opts.distance = 0.0;
        }
        if (!('angle' in opts)) {
            opts.angle = 60;
        }
        if (!('penumbra' in opts)) {
            opts.penumbra = 0.0;
        }
        if (!('target' in opts)) {
            opts.target = 'null';
        }

        // 2026-11-12: A-Frame 1.7+ (three.js r155+) uses physically based light units, which are about PI times dimmer
        // for the same number (A-Frame's own default intensity went from 1 to 3.14). Scale intensities up on newer
        // versions so that 'intensity: 1' looks the same as it always has, whichever A-Frame version is loaded.
        let intensity = opts.intensity * AFrameP5.lightIntensityScale();

        // also, in the older lighting a point / spot light with distance 0 (the default) never faded with distance,
        // but now it fades by 'decay' - so use a decay of 0 (no fading) in that case to keep the old look.
        // (lights with a distance > 0 fade differently in the newer lighting and can't be matched exactly - they
        // will look somewhat different on A-Frame 1.7+)
        let decay = opts.decay;
        if (AFrameP5.lightIntensityScale() != 1 && parseFloat(opts.distance) == 0) {
            decay = 0;
        }

        if (opts.type == 'directional') {
            entity.tag.setAttribute('light', 'color: ' + opts.color + '; intensity: ' + intensity + '; type: ' + opts.type);
        } else if (opts.type == 'ambient') {
            entity.tag.setAttribute('light', 'color: ' + opts.color + '; intensity: ' + intensity + '; type: ' + opts.type);
        } else if (opts.type == 'hemisphere') {
            entity.tag.setAttribute('light', 'color: ' + opts.color + '; intensity: ' + intensity + '; type: ' + opts.type + '; groundColor: ' + opts.groundColor);
        } else if (opts.type == 'point') {
            entity.tag.setAttribute('light', 'color: ' + opts.color + '; intensity: ' + intensity + '; type: ' + opts.type + '; distance: ' + opts.distance + '; decay: ' + decay);
        } else if (opts.type == 'spot') {
            entity.tag.setAttribute('light', 'color: ' + opts.color + '; intensity: ' + intensity + '; type: ' + opts.type + '; angle: ' + opts.angle + '; decay: ' + decay + '; distance: ' + opts.distance + '; penumbra: ' + opts.penumbra + '; target: ' + opts.target);
        }
    }


    // 2026-11-12: how much to multiply light intensities by for the loaded A-Frame version (see setLight)
    static lightIntensityScale() {
        if (typeof (AFRAME) === 'undefined' || !AFRAME.version) {
            return 1;
        }
        let parts = AFRAME.version.split('.');
        let major = parseInt(parts[0]);
        let minor = parseInt(parts[1]);
        if (major > 1 || (major == 1 && minor >= 7)) {
            return Math.PI;
        }
        return 1;
    }

    static setScale(opts, entity) {
        // set scale
        if ('scaleX' in opts) {
            entity.scaleX = opts.scaleX;
        } else {
            entity.scaleX = 1;
        }

        if ('scaleY' in opts) {
            entity.scaleY = opts.scaleY;
        } else {
            entity.scaleY = 1;
        }

        if ('scaleZ' in opts) {
            entity.scaleZ = opts.scaleZ;
        } else {
            entity.scaleZ = 1;
        }

        // set tag attributes
        entity.tag.setAttribute('scale', entity.scaleX + ' ' + entity.scaleY + ' ' + entity.scaleZ);
    }


    static setPosition(opts, entity) {
        // set position
        if ('x' in opts) {
            entity.x = opts.x;
        } else {
            entity.x = 0;
        }
        if ('y' in opts) {
            entity.y = opts.y;
        } else {
            entity.y = 0;
        }
        if ('z' in opts) {
            entity.z = opts.z;
        } else {
            entity.z = 0;
        }

        // set tag attributes
        entity.tag.setAttribute('position', entity.x + ' ' + entity.y + ' ' + entity.z);
    }


    static setRotation(opts, entity) {
        // set rotation
        if ('rotationX' in opts) {
            entity.rotationX = opts.rotationX;
        } else {
            entity.rotationX = 0;
        }
        if ('rotationY' in opts) {
            entity.rotationY = opts.rotationY;
        } else {
            entity.rotationY = 0;
        }
        if ('rotationZ' in opts) {
            entity.rotationZ = opts.rotationZ;
        } else {
            entity.rotationZ = 0;
        }

        // set tag attributes
        entity.tag.setAttribute('rotation', entity.rotationX + ' ' + entity.rotationY + ' ' + entity.rotationZ);
    }


    static setVisibility(opts, entity) {
        // set visibility
        if ('visible' in opts) {
            entity.visible = opts.visible;
            entity.tag.setAttribute('visible', opts.visible);
        } else {
            entity.visible = true;
            entity.tag.setAttribute('visible', true);
        }
    }



    static initializerSettersAndGetters(entity) {
        entity.getWorldPosition = function () {
            var vectorHUD = new THREE.Vector3();
            vectorHUD.setFromMatrixPosition(this.tag.object3D.matrixWorld);
            return vectorHUD;
        }

        entity.nudge = function (nx, ny, nz) {
            this.x += nx;
            this.y += ny;
            this.z += nz;

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }

        entity.constrainPosition = function (xmin, xmax, ymin, ymax, zmin, zmax) {
            if (this.x < xmin) {
                this.x = xmin;
            }
            if (this.y < ymin) {
                this.y = ymin;
            }
            if (this.z < zmin) {
                this.z = zmin;
            }
            if (this.x > xmax) {
                this.x = xmax;
            }
            if (this.y > ymax) {
                this.y = ymax;
            }
            if (this.z > zmax) {
                this.z = zmax;
            }

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }

        entity.setPosition = function (nx, ny, nz) {
            this.x = nx;
            this.y = ny;
            this.z = nz;

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }

        entity.getX = function () {
            return this.x;
        }

        entity.getY = function () {
            return this.y;
        }

        entity.getZ = function () {
            return this.z;
        }

        entity.getPosition = function () {
            return {
                x: this.x,
                y: this.y,
                z: this.z
            }
        }

        entity.setX = function (x) {
            this.x = x;

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }

        entity.setY = function (y) {
            this.y = y;

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }

        entity.setZ = function (z) {
            this.z = z;

            this.tag.setAttribute('position', this.x + ' ' + this.y + ' ' + this.z);
        }


        entity.setRotation = function (nx, ny, nz) {
            this.rotationX = nx;
            this.rotationY = ny;
            this.rotationZ = nz;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.rotateX = function (nx) {
            this.rotationX = nx;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.rotateY = function (ny) {
            this.rotationY = ny;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.rotateZ = function (nz) {
            this.rotationZ = nz;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.spinX = function (nx) {
            this.rotationX += nx;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.spinY = function (ny) {
            this.rotationY += ny;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.spinZ = function (nz) {
            this.rotationZ += nz;

            this.tag.setAttribute('rotation', this.rotationX + ' ' + this.rotationY + ' ' + this.rotationZ);
        }

        entity.getRotationX = function () {
            return this.rotationX;
        }

        entity.getRotationY = function () {
            return this.rotationY;
        }

        entity.getRotationZ = function () {
            return this.rotationZ;
        }

        entity.hide = function () {
            this.visible = false;

            this.tag.setAttribute('visible', this.visible);
        }

        entity.show = function () {
            this.visible = true;

            this.tag.setAttribute('visible', this.visible);
        }

        entity.toggleVisibility = function () {
            this.visible = !this.visible;

            this.tag.setAttribute('visible', this.visible);
        }

        entity.getVisibility = function () {
            return this.visible;
        }

        entity.getScale = function () {
            var s = {};
            s.x = this.scaleX;
            s.y = this.scaleY;
            s.z = this.scaleZ;
            return s;
        }

        entity.getScaleX = function () {
            return this.scaleX;
        }

        entity.getScaleY = function () {
            return this.scaleY;
        }

        entity.getScaleZ = function () {
            return this.scaleZ;
        }

        entity.setScale = function (x, y, z) {
            this.scaleX = x;
            this.scaleY = y;
            this.scaleZ = z;

            this.tag.setAttribute('scale', this.scaleX + ' ' + this.scaleY + ' ' + this.scaleZ);
        }

        entity.setScaleX = function (sx) {
            this.scaleX = sx;

            this.tag.setAttribute('scale', this.scaleX + ' ' + this.scaleY + ' ' + this.scaleZ);
        }

        entity.setScaleY = function (sy) {
            this.scaleY = sy;

            this.tag.setAttribute('scale', this.scaleX + ' ' + this.scaleY + ' ' + this.scaleZ);
        }

        entity.setScaleZ = function (sz) {
            this.scaleZ = sz;

            this.tag.setAttribute('scale', this.scaleX + ' ' + this.scaleY + ' ' + this.scaleZ);
        }

        entity.nudgeScale = function (v) {
            this.scaleX += v;
            this.scaleY += v;
            this.scaleZ += v;

            this.tag.setAttribute('scale', this.scaleX + ' ' + this.scaleY + ' ' + this.scaleZ);
        }


        entity.getProperty = function (prop) {
            if (prop in this) {
                return this[prop];
            }
            return 'none';
        }

        // child management
        entity.addChild = function (child) {
            // append to our child array
            this.children.push(child);

            // append to our DOM element
            AFrameP5.attachEntity(child, this.tag);
        }
        entity.add = entity.addChild

        entity.removeChild = function (child) {
            // first ensure that the item is actually a child
            var isChild = false;
            for (var i = 0; i < this.children.length; i++) {
                if (this.children[i] == child) {
                    isChild = true;
                    break;
                }
            }

            if (isChild) {
                this.children.splice(i, 1);
                this.tag.removeChild(child.tag);
            }
        }
        entity.remove = entity.removeChild


        entity.getChildren = function () {
            var returnChildren = [];
            for (var i = 0; i < this.children.length; i++) {
                returnChildren.push(this.children[i]);
            }

            return returnChildren;
        }

        // force an entity to look at the camera
        // 2026-11-12: lookAtUser(true) keeps the entity upright - it only turns left / right to face the user, which is
        // what you want for billboards like trees (otherwise they tip over backwards when the user walks up close)
        entity.lookAtUser = function (upright) {
            const worldPosition = new THREE.Vector3();
            AFrameP5.world_instance_reference.camera.cameraEl.object3D.getWorldPosition(worldPosition);
            if (upright) {
                // look at a point that's level with this entity, so it doesn't tilt up or down
                const myPosition = new THREE.Vector3();
                this.tag.object3D.getWorldPosition(myPosition);
                worldPosition.y = myPosition.y;
            }
            this.tag.object3D.lookAt(worldPosition);
        }

        entity.setSolid = function (s) {
            if (s && !this.solid) {
                AFrameP5.solidEntities.push(this);
            }
            else if (!s && this.solid) {
                let index = AFrameP5.solidEntities.indexOf(this);
                if (index > -1) {
                    AFrameP5.solidEntities.splice(index, 1);
                }
            }
            this.solid = s;
        }

        entity.getSolid = function () {
            return this.solid;
        }

        // 2026-11-22: physics-aware position / rotation getters and setters, and setVelocity, applyImpulse etc.
        AFrameP5.addPhysicsMethods(entity);



        // text units don't need geometry or material functions
        if (entity.prim == 'text') {
            return;
        }



        // material getters & setters
        entity.setColor = function (r, g, b) {
            if ('red' in this && 'green' in this && 'blue' in this) {
                this.red = parseInt(r);
                this.green = parseInt(g);
                this.blue = parseInt(b);

                AFrameP5.setMaterial(this);
            }
        }

        entity.setRed = function (r) {
            if ('red' in this) {
                this.red = parseInt(r);
                AFrameP5.setMaterial(this);
            }
        }

        entity.setGreen = function (g) {
            if ('green' in this) {
                this.green = parseInt(g);
                AFrameP5.setMaterial(this);
            }
        }

        entity.setBlue = function (b) {
            if ('blue' in this) {
                this.blue = parseInt(b);
                AFrameP5.setMaterial(this);
            }
        }

        entity.getRed = function () {
            if ('red' in this) {
                return this.red;
            }
            return "none";
        }

        entity.getGreen = function () {
            if ('green' in this) {
                return this.green;
            }
            return "none";
        }

        entity.getBlue = function () {
            if ('blue' in this) {
                return this.blue;
            }
            return "none";
        }

        entity.getOpacity = function () {
            if ('opacity' in this) {
                return this.opacity;
            }
            return "none";
        }
        entity.setOpacity = function (v) {
            if ('opacity' in this) {
                this.opacity = v;
                AFrameP5.setMaterial(this);
            }
        }

        // 2026-11-12: alphaTest getter / setter
        entity.getAlphaTest = function () {
            if ('alphaTest' in this) {
                return this.alphaTest;
            }
            return "none";
        }
        entity.setAlphaTest = function (v) {
            if ('alphaTest' in this) {
                this.alphaTest = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getTransparent = function () {
            if ('transparent' in this) {
                return this.transparent;
            }
            return "none";
        }
        entity.setTransparent = function (v) {
            if ('transparent' in this) {
                this.transparent = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getShader = function () {
            if ('shader' in this) {
                return this.shader;
            }
            return "none";
        }
        entity.setShader = function (v) {
            if ('shader' in this) {
                this.shader = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getSide = function () {
            if ('side' in this) {
                return this.side;
            }
            return "none";
        }
        entity.setSide = function (v) {
            if ('side' in this) {
                this.side = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getMetalness = function () {
            if ('metalness' in this) {
                return this.metalness;
            }
            return "none";
        }
        entity.setMetalness = function (v) {
            if ('metalness' in this) {
                this.metalness = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getRoughness = function () {
            if ('roughness' in this) {
                return this.roughness;
            }
            return "none";
        }
        entity.setRoughness = function (v) {
            if ('roughness' in this) {
                this.roughness = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getRepeatX = function () {
            if ('repeatX' in this) {
                return this.repeatX;
            }
            return "none";
        }
        entity.setRepeatX = function (v) {
            if ('repeatX' in this) {
                this.repeatX = v;
                AFrameP5.setMaterial(this);
            }
        }

        // 2026-11-12: repeatY getter / setter (to match repeatX)
        entity.getRepeatY = function () {
            if ('repeatY' in this) {
                return this.repeatY;
            }
            return "none";
        }
        entity.setRepeatY = function (v) {
            if ('repeatY' in this) {
                this.repeatY = v;
                AFrameP5.setMaterial(this);
            }
        }

        entity.getAsset = function () {
            if ('asset' in this) {
                return this.asset;
            }
            return "none";
        }
        entity.setAsset = function (v) {
            if ('asset' in this) {
                this.asset = v;
                AFrameP5.setMaterial(this);
            }
        }


        entity.getOpacity = function () {
            return this.opacity;
        }




        // geometry getters & setters
        entity.setWidth = function (nw) {
            if ('width' in this) {
                this.width = nw;
                AFrameP5.setGeometry(this);
            }
        }

        entity.setDepth = function (nd) {
            if ('depth' in this) {
                this.depth = nd;
                AFrameP5.setGeometry(this);
            }
        }

        entity.setHeight = function (nh) {
            if ('height' in this) {
                this.height = nh;
                AFrameP5.setGeometry(this);
            }
        }

        entity.getWidth = function () {
            if ('width' in this) {
                return this.width;
            }
            return 'none';
        }

        entity.getHeight = function () {
            if ('height' in this) {
                return this.height;
            }
            return 'none';
        }

        entity.getDepth = function () {
            if ('depth' in this) {
                return this.depth;
            }
            return 'none';
        }

        entity.getRadius = function () {
            if ('radius' in this) {
                return this.radius;
            }
            return 'none';
        }

        entity.setRadius = function (r) {
            if ('radius' in this) {
                this.radius = r;
                AFrameP5.setGeometry(this);
            }
        }

        entity.changeRadius = function (r) {
            if ('radius' in this) {
                this.radius += r;
                AFrameP5.setGeometry(this);
            }
        }


        entity.getSegmentsWidth = function () {
            if ('segmentsWidth' in this) {
                return this.segmentsWidth;
            }
            return "none";
        }
        entity.getSegmentsHeight = function () {
            if ('segmentsHeight' in this) {
                return this.segmentsHeight;
            }
            return "none";
        }
        entity.getPhiStart = function () {
            if ('phiStart' in this) {
                return this.phiStart;
            }
            return "none";
        }
        entity.getPhiLength = function () {
            if ('phiLength' in this) {
                return this.phiLength;
            }
            return "none";
        }
        entity.getThetaStart = function () {
            if ('thetaStart' in this) {
                return this.thetaStart;
            }
            return "none";
        }
        entity.getThetaLength = function () {
            if ('thetaLength' in this) {
                return this.thetaLength;
            }
            return "none";
        }
        entity.getArc = function () {
            if ('arc' in this) {
                return this.arc;
            }
            return "none";
        }

        entity.setSegmentsWidth = function (v) {
            if ('segmentsWidth' in this) {
                this.segmentsWidth = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setSegmentsHeight = function (v) {
            if ('segmentsHeight' in this) {
                this.segmentsHeight = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setPhiStart = function (v) {
            if ('phiStart' in this) {
                this.phiStart = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setPhiLength = function (v) {
            if ('phiLength' in this) {
                this.phiLength = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setThetaStart = function (v) {
            if ('thetaStart' in this) {
                this.thetaStart = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setThetaLength = function (v) {
            if ('thetaLength' in this) {
                this.thetaLength = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.getSegments = function () {
            if ('segments' in this) {
                return this.segments;
            }
            return "none";
        }
        entity.setSegments = function (v) {
            if ('segments' in this) {
                this.segments = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.getOpenEnded = function () {
            if ('openEnded' in this) {
                return this.openEnded;
            }
            return "none";
        }
        entity.getRadiusBottom = function () {
            if ('radiusBottom' in this) {
                return this.radiusBottom;
            }
            return "none";
        }
        entity.getRadiusTop = function () {
            if ('radiusTop' in this) {
                return this.radiusTop;
            }
            return "none";
        }
        entity.getRadiusInner = function () {
            if ('radiusInner' in this) {
                return this.radiusInner;
            }
            return "none";
        }
        entity.getRadiusOuter = function () {
            if ('radiusOuter' in this) {
                return this.radiusOuter;
            }
            return "none";
        }
        entity.getRadiusTubular = function () {
            if ('radiusTubular' in this) {
                return this.radiusTubular;
            }
            return "none";
        }
        entity.getSegmentsRadial = function () {
            if ('segmentsRadial' in this) {
                return this.segmentsRadial;
            }
            return "none";
        }
        entity.getSegmentsTubular = function () {
            if ('segmentsTubular' in this) {
                return this.segmentsTubular;
            }
            return "none";
        }
        entity.getSegmentsTheta = function () {
            if ('segmentsTheta' in this) {
                return this.segmentsTheta;
            }
            return "none";
        }
        entity.getSegmentsPhi = function () {
            if ('segmentsPhi' in this) {
                return this.segmentsPhi;
            }
            return "none";
        }
        entity.getP = function () {
            if ('p' in this) {
                return this.p;
            }
            return "none";
        }
        entity.getQ = function () {
            if ('q' in this) {
                return this.q;
            }
            return "none";
        }
        entity.setOpenEnded = function (v) {
            if ('openEnded' in this) {
                this.openEnded = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setRadiusBottom = function (v) {
            if ('radiusBottom' in this) {
                this.radiusBottom = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setRadiusTop = function (v) {
            if ('radiusTop' in this) {
                this.radiusTop = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setRadiusInner = function (v) {
            if ('radiusInner' in this) {
                this.radiusInner = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setRadiusOuter = function (v) {
            if ('radiusOuter' in this) {
                this.radiusOuter = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setRadiusTubular = function (v) {
            if ('radiusTubular' in this) {
                this.radiusTubular = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setSegmentsRadial = function (v) {
            if ('segmentsRadial' in this) {
                this.segmentsRadial = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setSegmentsTubular = function (v) {
            if ('segmentsTubular' in this) {
                this.segmentsTubular = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setSegmentsTheta = function (v) {
            if ('segmentsTheta' in this) {
                this.segmentsTheta = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setSegmentsPhi = function (v) {
            if ('segmentsPhi' in this) {
                this.segmentsPhi = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setArc = function (v) {
            if ('arc' in this) {
                this.arc = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setP = function (v) {
            if ('p' in this) {
                this.p = v;
                AFrameP5.setGeometry(this);
            }
        }
        entity.setQ = function (v) {
            if ('q' in this) {
                this.q = v;
                AFrameP5.setGeometry(this);
            }
        }


        // update texture (for canvas textures)
        entity.updateTexture = function () {
            try {
                this.tag.object3DMap.mesh.material.map.needsUpdate = true;
            } catch (e) { }
        }


    }

    static registerDynamicTexture(entity) {
        AFrameP5.entitiesUsingDynamicTextures.push(entity)
    }

    static updateDynamicTextures() {
        for (let i = 0; i < AFrameP5.entitiesUsingDynamicTextures.length; i++) {
            AFrameP5.entitiesUsingDynamicTextures[i].updateTexture();
        }
    }

    // 2026-11-12: turn raw thumbstick values into "UP" / "DOWN" / "LEFT" / "RIGHT" (or false when the stick is
    // barely pushed). The direction comes from whichever axis is pushed further, so slightly diagonal pushes still
    // count. Previously up / down was always checked first and each axis had to pass the threshold on its own, so
    // pushes that weren't almost perfectly straight were often missed (especially pushing right with the right thumb).
    static thumbstickDirection(x, y) {
        let threshold = AFrameP5.controller_sensitivity;
        if (Math.sqrt(x * x + y * y) <= threshold) {
            return false;
        }
        if (Math.abs(x) > Math.abs(y)) {
            return x < 0 ? "LEFT" : "RIGHT";
        }
        return y < 0 ? "UP" : "DOWN";
    }

    // 2026-11-12: add an entity's tag to a parent element (the scene, the HUD, a controller or another entity).
    // When an element is removed from the page, A-Frame tears down its geometry, material, text, light and model
    // (e.g. the geometry is replaced with an empty one) - and the same happens to everything inside it (e.g. the
    // children of a Container3D). It does NOT rebuild them if the same element is added back later or moved
    // somewhere else, so the entity just disappears. So if this entity has been on the page before, rebuild those
    // components - for the entity and everything inside it - after attaching it again.
    static attachEntity(entity, parentEl) {
        let el = entity.tag;
        let wasOnPageBefore = el.attachedBefore === true;

        // it's no longer held by a hand (addToController adds this back if needed)
        el.classList.remove('aframep5-held-left', 'aframep5-held-right');

        parentEl.appendChild(el);

        // update which lasers can point at it (it may have moved into or out of a hand)
        AFrameP5.refreshClickTargets(el);

        if (wasOnPageBefore) {
            AFrameP5.rebuildComponents(el);
            let inside = el.querySelectorAll('a-entity');
            for (let i = 0; i < inside.length; i++) {
                if (inside[i].attachedBefore === true) {
                    AFrameP5.rebuildComponents(inside[i]);
                }
            }
        }

        // 2026-11-22: entities with the 'physics' option get a physics body once they're in the world
        if (entity.physics) {
            AFrameP5.addToPhysics(entity, parentEl);
        }
        // and grabbable entities can be grabbed
        if (entity.grabbable) {
            AFrameP5.getGrabManager().add(entity);
        }

        // remember which elements have actually been on the page (and so have been set up by A-Frame). Something
        // added to a parent that isn't on the page yet (e.g. a child of a container that hasn't been added to the
        // world) hasn't been set up, so there's nothing to rebuild for it later.
        if (parentEl.isConnected) {
            el.attachedBefore = true;
            let inside = el.querySelectorAll('a-entity');
            for (let i = 0; i < inside.length; i++) {
                inside[i].attachedBefore = true;
            }
        }
    }

    // 2026-11-12: set an element's geometry / material / text / light / model up again from scratch, using its
    // current settings (see attachEntity)
    static rebuildComponents(el) {
        const names = ['geometry', 'material', 'text', 'light', 'gltf-model', 'obj-model'];
        for (let name of names) {
            let component = el.components[name];
            if (component) {
                try {
                    component.init();
                    component.update({});
                }
                catch (err) {
                    console.warn("AFrameP5: couldn't rebuild '" + name + "' after re-attaching an entity", err);
                }
            }
        }
    }

    // 2026-11-12: development build label, shown in the bottom left corner of the page (not visible inside immersive VR)
    static showDevBuildBadge() {
        let badge = document.createElement('div');
        badge.style.cssText = 'position: fixed; left: 8px; bottom: 8px; z-index: 99999; padding: 4px 8px; ' +
            'font: 12px/1.4 monospace; color: #fff; background: rgba(0,0,0,0.65); border-radius: 4px; pointer-events: none;';
        badge.textContent = 'AFrameP5 v' + AFrameP5.version + ' · dev build ' + AFrameP5.devBuild;

        // 2026-11-12: also show which p5 and A-Frame versions the page loaded (handy when trying new versions)
        if (typeof (p5) !== 'undefined' && p5.prototype && p5.prototype.VERSION) {
            badge.textContent += ' · p5 ' + p5.prototype.VERSION;
        }
        if (typeof (AFRAME) !== 'undefined' && AFRAME.version) {
            badge.textContent += ' · A-Frame ' + AFRAME.version;
        }
        document.body.appendChild(badge);

        // also show when the sketch file was last saved on the server
        let scripts = document.querySelectorAll('script[src]');
        for (let i = 0; i < scripts.length; i++) {
            if (scripts[i].src.indexOf('sketch') == -1) {
                continue;
            }
            fetch(scripts[i].src, { method: 'HEAD' })
                .then(function (response) {
                    let modified = response.headers.get('Last-Modified');
                    if (modified) {
                        badge.textContent += ' · sketch saved ' + new Date(modified).toLocaleString();
                    }
                })
                .catch(function () { });
        }
    }

    static generateIntersectionData(el, intersection) {
        if (!intersection || !intersection.point) {
            return null;
        }

        let intersectionData = {
            distance: intersection.distance,
            point3d: {
                x: intersection.point.x,
                y: intersection.point.y,
                z: intersection.point.z
            },
            uv: {
                x: 0,
                y: 0
            }
        };

        if (intersection.uv) {
            intersectionData.uv.x = intersection.uv.x;
            intersectionData.uv.y = intersection.uv.y;
        }

        if (el.eRef && el.eRef.dynamicTexture && intersection.uv) {
            intersectionData.point2d = {
                x: intersection.uv.x * el.eRef.dynamicTextureWidth,
                y: el.eRef.dynamicTextureHeight - intersection.uv.y * el.eRef.dynamicTextureHeight
            }
        }

        // Voxel Grid support
        if (el.components['voxel-grid'] && intersection.face) {
            const obj = el.object3D;
            obj.updateWorldMatrix(true, false);
            const inverseWorldMatrix = new THREE.Matrix4().copy(obj.matrixWorld).invert();

            // Local intersection point
            let localPoint = intersection.point.clone().applyMatrix4(inverseWorldMatrix);

            // Local normal
            let normal = intersection.face.normal.clone();

            // Voxel coordinate (inside the voxel we hit)
            let v = localPoint.clone().sub(normal.clone().multiplyScalar(0.1)).floor();

            // Adjacent coordinate (outside, where we would place a new voxel)
            let a = localPoint.clone().add(normal.clone().multiplyScalar(0.1)).floor();

            intersectionData.voxel = {
                x: v.x,
                y: v.y,
                z: v.z,
                face: { x: normal.x, y: normal.y, z: normal.z }
            };
            intersectionData.voxelAdjacent = {
                x: a.x,
                y: a.y,
                z: a.z
            };
        }

        return intersectionData;
    }

    // 2026-11-22: PHYSICS for objects (falling, bouncing, being pushed and thrown). Optional: it needs the
    // aframe-physics-system script (Cannon engine) in index.html, after A-Frame and before this library:
    //   <script src="https://cdn.jsdelivr.net/gh/c-frame/aframe-physics-system@v4.2.4/dist/aframe-physics-system.min.js"></script>
    // Students never use this class directly: entities get physics with the 'physics' option ('static', 'dynamic' or 'kinematic'),
    // and world.setPhysics() changes the settings. The World makes one of these the first time it's needed.
    // (The user's own gravity, jumping and solid walls are a separate, simpler system - see world.setGravity)
    static physics_manager = null;
    static physics_warned = false;

    // the physics manager, or null if the physics engine isn't loaded (then warn, once)
    static getPhysicsManager() {
        if (AFrameP5.physics_manager) {
            return AFrameP5.physics_manager;
        }
        if (!AFRAME.systems.physics) {
            if (!AFrameP5.physics_warned) {
                AFrameP5.physics_warned = true;
                console.warn('AFrameP5: physics needs the physics engine. Add this line to index.html, after A-Frame and before aframep5:\n' +
                    '<script src="https://cdn.jsdelivr.net/gh/c-frame/aframe-physics-system@v4.2.4/dist/aframe-physics-system.min.js"></script>');
            }
            return null;
        }
        let world = AFrameP5.world_instance_reference;
        if (!world) {
            return null;
        }
        AFrameP5.physics_manager = new AFrameP5.PhysicsManager(world);
        return AFrameP5.physics_manager;
    }

    // called when an entity is added somewhere (see attachEntity): give it a physics body if it asked for one
    static addToPhysics(entity, parentEl) {
        let world = AFrameP5.world_instance_reference;
        if (!world || parentEl !== world.scene) {
            console.warn('AFrameP5: physics only works on objects added straight to the world (world.add), not inside a container or the HUD');
            return;
        }
        let manager = AFrameP5.getPhysicsManager();
        if (manager) {
            manager.add(entity);
        }
    }

    static PhysicsManager = class {

        // the collision group static bodies are put in (moving bodies stay in group 1), so the fast-object guard can
        // look for them
        static STATIC_GROUP = 2;
        // the user's body (see setUserBody) is in its own group, so held objects can ignore it
        static USER_GROUP = 4;

        constructor(world) {
            this.world = world;
            // one record per object: { entity, component, mass, bounce, friction, lastPosition }
            this.records = [];
            this.debug = false;
            this.gravity = 9.8;
            // physics runs in fixed steps of this many seconds (see whenReady)
            this.timeStep = 1 / 60;
            // how long physics takes per frame (milliseconds, smoothed)
            this.stepTime = 0;
            // frames drawn per second, measured from A-Frame's own frame loop (see getStats)
            this.fps = 0;
            // the user's body: { body, height, placed } (see setUserBody)
            this.userBody = null;

            let _this = this;
            this.whenReady(function () {
                let driver = _this.system.driver;
                // "sleeping" objects (ones that have come to rest) cost nothing until something touches them
                driver.world.allowSleep = true;
                driver.world.gravity.set(0, -_this.gravity, 0);
                // aframe-physics-system checks every pair of objects for collisions. Sweep and prune only checks
                // objects that are near each other (0.7 instead of 1.2 ms per frame with 118 objects)
                driver.world.broadphase = new CANNON.SAPBroadphase(driver.world);
                // aframe-physics-system steps the world once per frame by however long that frame took. Cannon tunes
                // its contacts to the step length, so uneven frames make resting objects jitter: stacks crept sideways
                // and fell over by themselves. Fixed steps (more than one when a frame is slow) keep them still, and
                // objects are drawn in between two steps (see drawInterpolated), so motion stays smooth at 72 or 90 fps
                driver.step = function (frameTime) {
                    let start = performance.now();
                    driver.world.step(_this.timeStep, frameTime, 4);
                    _this.stepTime = _this.stepTime * 0.95 + (performance.now() - start) * 0.05;
                };
            });
            world.scene.setAttribute('aframep5-physics-ticker', '');
        }

        // the scene creates its physics system when it starts up, which can be after setup() runs
        get system() {
            return this.world.scene.systems ? this.world.scene.systems.physics : undefined;
        }

        // the physics world is created when the scene starts - run fn once it exists
        whenReady(fn) {
            let _this = this;
            let system = this.system;
            if (system && system.initialized && system.driver && system.driver.world) {
                fn();
            }
            else {
                setTimeout(function () { _this.whenReady(fn); }, 50);
            }
        }

        // world.setPhysics: gravity (meters per second per second, pulling down: 9.8 like on Earth, 0 for space),
        // debug (true: red outlines around every physics shape)
        setSettings(opts) {
            let _this = this;
            if ('gravity' in opts) {
                this.gravity = opts.gravity;
                this.whenReady(function () {
                    _this.system.driver.world.gravity.set(0, -_this.gravity, 0);
                });
            }
            if ('debug' in opts) {
                this.setDebug(opts.debug);
            }
            if ('userBody' in opts) {
                this.setUserBody(opts.userBody);
            }
        }

        // a physics body for the user (world.setPhysics({ userBody: true })): three balls stacked from the feet up to
        // the eyes, following the camera. Walking into things pushes and kicks them, and in a collideFunction the user
        // shows up as other == 'user'. (Whether the user can walk through things is separate: see 'solid')
        // opts: true, false (no body), or { radius (0.3 m), mass (20 kg) }
        setUserBody(opts) {
            let _this = this;
            this.whenReady(function () {
                let world = _this.system.driver.world;
                if (_this.userBody) {
                    world.removeBody(_this.userBody.body);
                    _this.userBody = null;
                }
                if (!opts) {
                    return;
                }
                let settings = typeof opts === 'object' ? opts : {};
                let radius = settings.radius || 0.3;
                // the library's user is 1.6 m tall (see AFrameP5.isColliding)
                let height = 1.6;
                // a heavy dynamic body that is steered towards the camera every frame (see moveUserBody). A kinematic body
                // would be the obvious choice, but it's infinitely heavy: a ball trapped between the user and a wall got
                // squeezed through the wall. A heavy one gives way instead. It doesn't tip over
                let body = new CANNON.Body({ mass: settings.mass || 20, type: CANNON.Body.DYNAMIC, fixedRotation: true });
                body.addShape(new CANNON.Sphere(radius), new CANNON.Vec3(0, -height / 2 + radius, 0));
                body.addShape(new CANNON.Sphere(radius), new CANNON.Vec3(0, 0, 0));
                body.addShape(new CANNON.Sphere(radius), new CANNON.Vec3(0, height / 2 - radius, 0));
                body.updateMassProperties();
                body.material = new CANNON.Material({ friction: 0.1, restitution: 0.3 });
                body.allowSleep = false;
                body.collisionFilterGroup = AFrameP5.PhysicsManager.USER_GROUP;
                body.isAFrameP5User = true;
                // added to the physics world directly: aframe-physics-system expects every body it manages to have an entity
                world.addBody(body);
                _this.userBody = { body: body, height: height, placed: false };
            });
        }

        // move the user's body towards the camera. It's moved with a velocity (rather than put there), so when a ball is
        // trapped between the user and a wall the body is held back instead of squeezing the ball through the wall
        moveUserBody(timeDelta) {
            let user = this.userBody;
            if (!user) {
                return;
            }
            let eye = new THREE.Vector3();
            this.world.camera.cameraEl.object3D.getWorldPosition(eye);
            let target = new CANNON.Vec3(eye.x, eye.y - user.height / 2, eye.z);
            let body = user.body;
            let dt = timeDelta / 1000;
            // the first frame, a teleport (setUserPosition), or the body got stuck far behind: put it there directly
            if (!user.placed || dt <= 0 || body.position.distanceTo(target) > 1) {
                this.setBodyPose(body, target, null);
                body.velocity.set(0, 0, 0);
                user.placed = true;
            }
            else {
                // the velocity that gets it to the camera by the next frame. With fixed steps, the next frame runs about
                // (time left over + this frame's length) / step length steps - aim to arrive at the end of those
                let steps = Math.floor((this.system.driver.world.accumulator + dt) / this.timeStep);
                let time = Math.min(4, Math.max(1, steps)) * this.timeStep;
                body.velocity.copy(target.vsub(body.position).scale(1 / time));
            }
            body.angularVelocity.set(0, 0, 0);
        }

        // held objects don't bump into the user's body (your hands are usually inside it). After they're let go, they
        // start bumping into it again once they're clear of it - so a throw doesn't hit the thrower
        ignoreUser(body, on) {
            body.collisionFilterMask = on ? ~AFrameP5.PhysicsManager.USER_GROUP : -1;
        }

        restoreUserCollisions() {
            let user = this.userBody;
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (!record.ignoringUser || record.held || !body) {
                    continue;
                }
                let clear = !user;
                if (user) {
                    body.computeAABB();
                    user.body.computeAABB();
                    clear = !body.aabb.overlaps(user.body.aabb);
                }
                if (clear) {
                    this.ignoreUser(body, false);
                    record.ignoringUser = false;
                }
            }
        }

        // for checking performance: { objects, awake (moving objects that aren't asleep - the ones that cost time),
        // stepTime (how long physics takes per frame, in milliseconds), fps (frames the headset / browser actually draws
        // per second - p5's frameRate() counts draw() calls instead, which can differ: on the Quest's 90 Hz display,
        // draw() runs on every other frame, 45 times a second) }
        getStats() {
            let awake = 0;
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (body && body.type === CANNON.Body.DYNAMIC && body.sleepState !== CANNON.Body.SLEEPING) {
                    awake++;
                }
            }
            return {
                objects: this.records.length,
                awake: awake,
                stepTime: Math.round(this.stepTime * 100) / 100,
                fps: Math.round(this.fps)
            };
        }

        // give an entity a physics body, using its options:
        //   physics: 'static' (never moves), 'dynamic' (moved by physics) or 'kinematic' (moved by your code)
        //   mass (1), bounce (0.4), friction (0.1)
        //   shape: 'auto' (the default: fits the shape; one shape per part for a Container3D, a box around a model),
        //          'box', 'sphere', 'cylinder', 'hull' (shrink-wrapped) or 'compound' (one shape per part)
        //   asleep: true - stays perfectly still until something hits it (stacks and towers)
        //   sensor: true - things pass through it, but its collideFunction still runs (a "trigger zone")
        add(entity) {
            if (this.getRecord(entity)) {
                return;
            }
            let opts = entity.opts;
            if (entity.physics !== 'static' && entity.physics !== 'dynamic' && entity.physics !== 'kinematic') {
                console.warn("AFrameP5: physics should be 'static', 'dynamic' or 'kinematic', not '" + entity.physics + "'");
                return;
            }
            let dynamic = entity.physics === 'dynamic';
            // kinematic objects start out as static bodies (aframe-physics-system copies the entity's position into
            // bodies with no mass before every step), then become kinematic (see below)
            let component = dynamic ? 'dynamic-body' : 'static-body';
            let record = {
                entity: entity,
                component: component,
                mass: dynamic ? (opts.mass || 1) : 0,
                bounce: opts.bounce !== undefined ? opts.bounce : 0.4,
                // Cannon's friction is much stronger than real-world numbers suggest (at 0.3 x 0.3 a pushed box tips
                // over instead of sliding), so it's kept small: 0.1 x 0.1 = 0.01, aframe-physics-system's own default
                friction: opts.friction !== undefined ? opts.friction : 0.1,
                kinematic: entity.physics === 'kinematic',
                sensor: !!opts.sensor,
                asleep: !!opts.asleep,
                // being held in a hand (see grabbed / released)
                held: false,
                lastPosition: null,
                lastKinematic: null,
                // a velocity / pushes given before the body is in the physics world (a moment after world.add):
                // they're applied once it is (see applyPending)
                pendingVelocity: null,
                pendingImpulses: []
            };
            this.records.push(record);

            // the shape: one per part for a container, a box around a model (once it has loaded)
            let shape = opts.shape || 'auto';
            if (shape === 'auto' && entity.prim === 'container') {
                shape = 'compound';
            }
            else if (shape === 'auto' && (entity.prim === 'obj' || entity.prim === 'gltf')) {
                shape = 'box';
            }
            let attributes = { shape: shape === 'compound' ? 'none' : shape };
            if (dynamic) {
                attributes.mass = record.mass;
                // slows things down a little, so they settle
                attributes.linearDamping = 0.1;
                attributes.angularDamping = 0.1;
            }

            // the body is created when the entity's shape is ready - then give it its own bounce and friction
            // (two touching objects' values are multiplied)
            let _this = this;
            entity.tag.addEventListener('body-loaded', function () {
                let body = entity.tag.body;
                body.material = new CANNON.Material({ friction: record.friction, restitution: record.bounce });
                if (!dynamic && !record.kinematic && !record.sensor) {
                    body.collisionFilterGroup = AFrameP5.PhysicsManager.STATIC_GROUP;
                }
                if (record.sensor) {
                    body.collisionResponse = false;
                }
                // a kinematic body follows its entity and gets its velocity from us (see moveKinematics). The
                // 'velocity' component would also move the entity by that velocity after each step, so it's removed.
                // Cannon lets kinematic bodies fall asleep, and two sleeping bodies don't collide, so they never sleep
                if (record.kinematic) {
                    body.type = CANNON.Body.KINEMATIC;
                    body.allowSleep = false;
                    body.wakeUp();
                    entity.tag.removeAttribute('velocity');
                }
                if (record.asleep) {
                    body.sleep();
                    // it was put exactly on top of (or next to) other objects, so Cannon doesn't know they touch:
                    // when it wakes up, wake up the sleeping objects touching it too (and they wake up theirs)
                    body.addEventListener('wakeup', function () {
                        _this.wakeNeighbours(body);
                    });
                }
                if (_this.debug) {
                    _this.showWireframe(record, true);
                }
            }, { once: true });
            entity.tag.addEventListener('collide', function (e) {
                _this.queueCollision(record, e);
            });
            entity.tag.setAttribute(component, attributes);
            if (shape === 'compound') {
                this.whenBodyExists(entity, function () {
                    _this.addCompoundShapes(entity, component);
                });
            }
        }

        // run fn once the entity's (empty) body has been created
        whenBodyExists(entity, fn) {
            let _this = this;
            if (entity.tag.body) {
                fn();
            }
            else if (this.getRecord(entity)) {
                setTimeout(function () { _this.whenBodyExists(entity, fn); }, 50);
            }
        }

        // a Container3D gets one shape for each object inside it, in the same place and at the same angle: boxes,
        // spheres and cylinders exactly, anything else as a box around it. (aframe-physics-system would put one big
        // box around everything, so a hammer would roll around like a brick)
        // Note: the container's middle (its 0, 0, 0) is the body's balance point (center of mass)
        addCompoundShapes(entity, component) {
            let root = entity.tag.object3D;
            root.updateWorldMatrix(true, true);
            // the container's position and angle, without its scale (the shapes get the scale instead)
            let rootPosition = new THREE.Vector3();
            let rootQuaternion = new THREE.Quaternion();
            root.matrixWorld.decompose(rootPosition, rootQuaternion, new THREE.Vector3());
            let toContainer = new THREE.Matrix4().compose(rootPosition, rootQuaternion, new THREE.Vector3(1, 1, 1)).invert();

            let count = 0;
            for (let el of entity.tag.querySelectorAll('a-entity')) {
                let geometry = el.components.geometry ? el.getAttribute('geometry') : null;
                let model = el.getObject3D('mesh') && (el.hasAttribute('obj-model') || el.hasAttribute('gltf-model'));
                if (!geometry && !model) {
                    continue;
                }
                // where the part is inside the container
                let position = new THREE.Vector3();
                let quaternion = new THREE.Quaternion();
                let scale = new THREE.Vector3();
                new THREE.Matrix4().multiplyMatrices(toContainer, el.object3D.matrixWorld).decompose(position, quaternion, scale);

                let shape;
                let primitive = geometry ? geometry.primitive : 'model';
                if (primitive === 'box') {
                    shape = new CANNON.Box(new CANNON.Vec3(geometry.width / 2 * scale.x, geometry.height / 2 * scale.y, geometry.depth / 2 * scale.z));
                }
                else if (primitive === 'sphere') {
                    shape = new CANNON.Sphere(geometry.radius * Math.max(scale.x, scale.y, scale.z));
                }
                else if (primitive === 'cylinder') {
                    shape = new CANNON.Cylinder(geometry.radius * scale.x, geometry.radius * scale.x, geometry.height * scale.y, 12);
                    // Cannon's cylinders lie along the z axis, A-Frame's stand along y: turn it upright
                    quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2));
                }
                else {
                    // anything else: a box around the part's own shape (it may not be centered on the part's middle)
                    let box = this.localBox(el);
                    if (box.isEmpty()) {
                        continue;
                    }
                    let size = box.getSize(new THREE.Vector3());
                    let center = box.getCenter(new THREE.Vector3()).multiply(scale).applyQuaternion(quaternion);
                    position.add(center);
                    shape = new CANNON.Box(new CANNON.Vec3(
                        Math.max(size.x / 2 * scale.x, 0.005), Math.max(size.y / 2 * scale.y, 0.005), Math.max(size.z / 2 * scale.z, 0.005)));
                }
                entity.tag.components[component].addShape(shape,
                    new CANNON.Vec3(position.x, position.y, position.z),
                    new CANNON.Quaternion(quaternion.x, quaternion.y, quaternion.z, quaternion.w));
                count++;
            }
            if (count === 0) {
                console.warn('AFrameP5: this container has nothing inside it to make a physics shape from (add its children before adding it to the world)');
            }
        }

        // a box around an element's own mesh (or model), in the element's own coordinates
        localBox(el) {
            let box = new THREE.Box3();
            let mesh = el.getObject3D('mesh');
            if (!mesh) {
                return box;
            }
            let toLocal = new THREE.Matrix4().copy(el.object3D.matrixWorld).invert();
            mesh.traverse(function (o) {
                if (o.isMesh && o.geometry) {
                    if (!o.geometry.boundingBox) {
                        o.geometry.computeBoundingBox();
                    }
                    let m = new THREE.Matrix4().multiplyMatrices(toLocal, o.matrixWorld);
                    box.union(o.geometry.boundingBox.clone().applyMatrix4(m));
                }
            });
            return box;
        }

        // wake up the sleeping objects whose boxes touch this body's box
        wakeNeighbours(body) {
            body.computeAABB();
            let near = new CANNON.AABB();
            near.copy(body.aabb);
            near.lowerBound.vsub(new CANNON.Vec3(0.01, 0.01, 0.01), near.lowerBound);
            near.upperBound.vadd(new CANNON.Vec3(0.01, 0.01, 0.01), near.upperBound);
            for (let record of this.records) {
                let other = this.getBody(record.entity);
                if (other && other !== body && other.sleepState === CANNON.Body.SLEEPING) {
                    other.computeAABB();
                    if (other.aabb.overlaps(near)) {
                        other.wakeUp();
                    }
                }
            }
        }

        // collisions: aframe-physics-system re-sends Cannon's 'collide' event (the moment two objects first touch) on
        // the entity's element. Cannon reuses the event object, so copy what we need now, and call the
        // collideFunction later (see tock), after the physics step, when it's safe to move or remove things
        queueCollision(record, e) {
            let body = record.entity.tag.body;
            // events bubble up from inside containers - only handle this entity's own
            if (!record.entity.collideFunction || e.target !== record.entity.tag || !body) {
                return;
            }
            let c = e.detail.contact;
            let mine = c.bi === body;
            let point = mine ? c.bi.position.vadd(c.ri) : c.bj.position.vadd(c.rj);
            this.pushCollision(record, e.detail.body, Math.abs(c.getImpactVelocityAlongNormal()), point);
        }

        pushCollision(record, otherBody, speed, point) {
            if (!record || !record.entity.collideFunction) {
                return;
            }
            this.collisions = this.collisions || [];
            // the same two objects only count once per frame
            for (let c of this.collisions) {
                if (c.record === record && c.otherBody === otherBody) {
                    return;
                }
            }
            this.collisions.push({ record: record, otherBody: otherBody, speed: speed, point3d: { x: point.x, y: point.y, z: point.z } });
        }

        // call the collideFunctions for the collisions of the last frame: collideFunction(entity, other, hit), where
        // other is the entity it hit ('user' for the user's body, null for anything else) and hit is
        // { speed (how hard, in meters per second), point3d (where) }
        callCollideFunctions() {
            let collisions = this.collisions || [];
            this.collisions = [];
            for (let c of collisions) {
                let other = null;
                if (c.otherBody.isAFrameP5User) {
                    other = 'user';
                }
                else {
                    for (let record of this.records) {
                        if (record.entity.tag === c.otherBody.el) {
                            other = record.entity;
                            break;
                        }
                    }
                }
                try {
                    c.record.entity.collideFunction(c.record.entity, other, { speed: c.speed, point3d: c.point3d });
                }
                catch (err) {
                    console.error('Error in collideFunction:', err);
                }
            }
        }

        // kinematic objects: work out how fast the code moved and turned them since the last frame, and give their
        // bodies that velocity, so they push things with the right momentum
        moveKinematics(timeDelta) {
            let dt = timeDelta / 1000;
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (!record.kinematic || !body) {
                    continue;
                }
                let object = record.entity.tag.object3D;
                let position = new THREE.Vector3();
                let quaternion = new THREE.Quaternion();
                object.updateWorldMatrix(true, false);
                object.matrixWorld.decompose(position, quaternion, new THREE.Vector3());
                if (record.lastKinematic && dt > 0) {
                    let v = position.clone().sub(record.lastKinematic.position).divideScalar(dt);
                    body.velocity.set(v.x, v.y, v.z);
                    // the turn since the last frame, as an axis and an angle
                    let dq = quaternion.clone().multiply(record.lastKinematic.quaternion.clone().invert());
                    if (dq.w < 0) {
                        dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
                    }
                    let angle = 2 * Math.acos(Math.min(1, dq.w));
                    let s = Math.sqrt(1 - dq.w * dq.w);
                    if (s > 0.0001) {
                        body.angularVelocity.set(dq.x / s * angle / dt, dq.y / s * angle / dt, dq.z / s * angle / dt);
                    }
                    else {
                        body.angularVelocity.set(0, 0, 0);
                    }
                }
                record.lastKinematic = { position: position, quaternion: quaternion };
            }
        }

        remove(entity) {
            let record = this.getRecord(entity);
            if (record) {
                entity.tag.removeAttribute(record.component);
                this.records.splice(this.records.indexOf(record), 1);
            }
        }

        getRecord(entity) {
            for (let record of this.records) {
                if (record.entity === entity) {
                    return record;
                }
            }
            return null;
        }

        // the CANNON.Body (null until it has been created)
        getBody(entity) {
            return entity.tag.body || null;
        }

        setVelocity(entity, x, y, z) {
            let body = this.getBody(entity);
            let record = this.getRecord(entity);
            if (body && body.world) {
                body.velocity.set(x, y, z);
                body.wakeUp();
            }
            else if (record) {
                // the body isn't in the physics world yet: give it this velocity as soon as it is
                record.pendingVelocity = { x: x, y: y, z: z };
            }
        }

        // apply velocities and pushes that were given before the body was in the physics world. (When
        // aframe-physics-system adds a body, it sets its velocity from the 'velocity' attribute, 0 - so they can't
        // be applied any earlier)
        applyPending() {
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (!body || !body.world || (!record.pendingVelocity && record.pendingImpulses.length === 0)) {
                    continue;
                }
                let v = record.pendingVelocity;
                let pushes = record.pendingImpulses;
                record.pendingVelocity = null;
                record.pendingImpulses = [];
                if (v) {
                    this.setVelocity(record.entity, v.x, v.y, v.z);
                }
                for (let push of pushes) {
                    this.applyImpulse(record.entity, push.x, push.y, push.z, push.point);
                }
            }
        }

        getVelocity(entity) {
            let body = this.getBody(entity);
            return body ? { x: body.velocity.x, y: body.velocity.y, z: body.velocity.z } : { x: 0, y: 0, z: 0 };
        }

        // a sudden push at a point in the world (e.g. hit.point3d), or at the middle of the object
        applyImpulse(entity, x, y, z, point) {
            let body = this.getBody(entity);
            let record = this.getRecord(entity);
            if (!body || !body.world) {
                // the body isn't in the physics world yet: push it as soon as it is
                if (record) {
                    record.pendingImpulses.push({ x: x, y: y, z: z, point: point });
                }
                return;
            }
            let relative = new CANNON.Vec3(0, 0, 0);
            if (point) {
                relative.set(point.x - body.position.x, point.y - body.position.y, point.z - body.position.z);
            }
            body.applyImpulse(new CANNON.Vec3(x, y, z), relative);
            body.wakeUp();
        }

        // where a physics object is: its body's position, or (if it was only just added and has no body yet) the
        // position it was given (physics objects are always straight in the world, so that's a world position)
        whereIs(entity) {
            let body = this.getBody(entity);
            if (body && body.world) {
                return new THREE.Vector3(body.position.x, body.position.y, body.position.z);
            }
            return new THREE.Vector3(entity.x, entity.y, entity.z);
        }

        // push an object away from the user at 'speed' meters per second (a change in speed, so heavy and light things
        // move the same way). The push is level (pushing down into a table would just press it into the table).
        // hit (from a clickFunction) pushes at that spot, so pushing near an edge makes it spin
        push(entity, speed, hit) {
            let record = this.getRecord(entity);
            if (!record || record.component !== 'dynamic-body') {
                return;
            }
            let eye = new THREE.Vector3();
            this.world.camera.cameraEl.object3D.getWorldPosition(eye);
            let point = hit && hit.point3d ? new THREE.Vector3(hit.point3d.x, hit.point3d.y, hit.point3d.z) : this.whereIs(entity);
            let direction = point.clone().sub(eye);
            direction.y = 0;
            if (direction.lengthSq() < 0.000001) {
                // right underneath the user: push it the way they're looking
                this.world.camera.cameraEl.object3D.getWorldDirection(direction);
                direction.negate();
                direction.y = 0;
            }
            direction.setLength(speed * record.mass);
            this.applyImpulse(entity, direction.x, direction.y, direction.z, hit && hit.point3d ? hit.point3d : null);
        }

        // throw an object from where it is so it lands on x, y, z, flying at about 'speed' meters per second
        throwTo(entity, x, y, z, speed) {
            let start = this.whereIs(entity);
            let dx = x - start.x;
            let dy = y - start.y;
            let dz = z - start.z;
            let distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (distance < 0.0001 || !(speed > 0)) {
                return;
            }
            // the time it takes, and the extra speed upwards to make up for gravity pulling it down on the way
            let time = distance / speed;
            let velocity = new THREE.Vector3(dx / time, dy / time + 0.5 * this.gravity * time, dz / time);
            // air drag (linearDamping 0.1) slows it down a little on the way, so start it a little faster:
            // with damping d it covers v0 * ((1 - d)^t - 1) / ln(1 - d) meters in t seconds instead of v0 * t
            let d = 1 - 0.1;
            velocity.multiplyScalar(time * Math.log(d) / (Math.pow(d, time) - 1));
            this.setVelocity(entity, velocity.x, velocity.y, velocity.z);
        }

        // bounce, friction and mass can be changed at any time
        setMaterial(entity, property, value) {
            let record = this.getRecord(entity);
            let body = this.getBody(entity);
            if (!record) {
                return;
            }
            record[property] = value;
            if (body && body.material && property === 'bounce') {
                body.material.restitution = value;
            }
            if (body && body.material && property === 'friction') {
                body.material.friction = value;
            }
            if (body && property === 'mass' && record.component === 'dynamic-body') {
                body.mass = value;
                body.updateMassProperties();
            }
        }

        // put an object somewhere instantly and stop it (rotations in degrees). Used by the position / rotation setters
        teleport(entity, x, y, z, rotationX, rotationY, rotationZ) {
            let body = this.getBody(entity);
            let held = this.getRecord(entity);
            // (while it's held, the hand decides where it is)
            if (!body || (held && held.held)) {
                return;
            }
            let d = THREE.MathUtils.degToRad;
            let q = new THREE.Quaternion().setFromEuler(new THREE.Euler(d(rotationX), d(rotationY), d(rotationZ), 'YXZ'));
            this.setBodyPose(body, new CANNON.Vec3(x, y, z), new CANNON.Quaternion(q.x, q.y, q.z, q.w));
            body.velocity.set(0, 0, 0);
            body.angularVelocity.set(0, 0, 0);
            entity.tag.object3D.position.set(x, y, z);
            entity.tag.object3D.quaternion.copy(q);
            let record = this.getRecord(entity);
            if (record) {
                record.lastPosition = null;
            }
            // an object that started asleep goes back to sleep (perfectly still until something hits it)
            if (record && record.asleep) {
                body.sleep();
            }
            else {
                body.wakeUp();
            }
        }

        // put a body somewhere directly. With fixed steps, the pose it's drawn at (interpolated, see drawInterpolated)
        // and the pose of the step before have to move too, or it would be drawn back where it was for a frame
        setBodyPose(body, position, quaternion) {
            body.position.copy(position);
            body.previousPosition.copy(position);
            body.interpolatedPosition.copy(position);
            if (quaternion) {
                body.quaternion.copy(quaternion);
                body.previousQuaternion.copy(quaternion);
                body.interpolatedQuaternion.copy(quaternion);
            }
        }

        // red outlines around every physics shape
        setDebug(on) {
            this.debug = on;
            for (let record of this.records) {
                this.showWireframe(record, on);
            }
        }

        showWireframe(record, on) {
            let component = record.entity.tag.components[record.component];
            if (!component || !component.body) {
                return;
            }
            if (on && !component.wireframe) {
                component.createWireframe(component.body);
            }
            if (component.wireframe) {
                component.wireframe.visible = on;
            }
        }

        // grabbing (see AFrameP5.GrabManager): while held, a dynamic object is "kinematic" - it follows the hand and
        // pushes other objects, but gravity and collisions don't move it. (aframe-physics-system moves a body with no
        // mass to wherever its entity is, before every step)
        grabbed(entity) {
            let record = this.getRecord(entity);
            let body = this.getBody(entity);
            if (!record || !body) {
                return;
            }
            this.ignoreUser(body, true);
            record.ignoringUser = true;
            if (record.component !== 'dynamic-body') {
                return;
            }
            record.held = true;
            body.type = CANNON.Body.KINEMATIC;
            // don't fall asleep while held still (a sleeping body doesn't collide with sleeping objects)
            body.allowSleep = false;
            body.mass = 0;
            body.updateMassProperties();
            body.velocity.set(0, 0, 0);
            body.angularVelocity.set(0, 0, 0);
            body.wakeUp();
            // its speed is set directly (see moveHeld). The 'velocity' component would copy its own value into the body
            // before each step, and also move the entity ahead by that speed after each step (with the throw scale,
            // up to 25 cm a frame - far enough to start the wall check on the other side of a wall)
            entity.tag.removeAttribute('velocity');
        }

        // let go: back to a normal dynamic object, flying off with the hand's speed and spin
        released(entity, velocity, angularVelocity) {
            let record = this.getRecord(entity);
            let body = this.getBody(entity);
            if (!record || !body || !record.held) {
                return;
            }
            record.held = false;
            record.lastPosition = null;
            // (aframe-physics-system's bodies normally have a 'velocity' component)
            entity.tag.setAttribute('velocity', { x: 0, y: 0, z: 0 });

            // start from exactly where the hand left it
            let object = entity.tag.object3D;
            this.setBodyPose(body,
                new CANNON.Vec3(object.position.x, object.position.y, object.position.z),
                new CANNON.Quaternion(object.quaternion.x, object.quaternion.y, object.quaternion.z, object.quaternion.w));

            body.type = CANNON.Body.DYNAMIC;
            body.allowSleep = true;
            body.mass = record.mass;
            body.updateMassProperties();
            body.velocity.set(velocity.x, velocity.y, velocity.z);
            body.angularVelocity.set(angularVelocity.x, angularVelocity.y, angularVelocity.z);
            body.wakeUp();
        }

        // a held object's body gets the hand's speed and spin, so it hits other objects with the right momentum
        // (the far end of a swung bat harder than the handle). aframe-physics-system moves it back to where the hand
        // put it before each step
        moveHeld() {
            let grab = AFrameP5.grab_manager;
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (!record.held || !body || !grab) {
                    continue;
                }
                let held = grab.getHeldVelocity(record.entity);
                body.velocity.set(held.velocity.x, held.velocity.y, held.velocity.z);
                body.angularVelocity.set(held.angularVelocity.x, held.angularVelocity.y, held.angularVelocity.z);
            }
        }

        // every frame, after the physics step (see the 'aframep5-physics-ticker' component)
        tock(time, timeDelta) {
            if (timeDelta > 0) {
                this.fps = this.fps === 0 ? 1000 / timeDelta : this.fps * 0.95 + 1000 / timeDelta * 0.05;
            }
            this.applyPending();
            this.moveHeld();
            this.restoreUserCollisions();
            this.moveKinematics(timeDelta);
            this.moveUserBody(timeDelta);
            this.guardFastObjects();
            this.drawInterpolated();
            this.callCollideFunctions();
        }

        // with fixed steps, a frame usually falls between two physics steps: draw moving objects at the in-between pose
        // Cannon works out (instead of the last step's), so they move smoothly
        drawInterpolated() {
            let sceneObject = this.world.scene.object3D;
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                let object = record.entity.tag.object3D;
                if (!body || body.type !== CANNON.Body.DYNAMIC || object.parent !== sceneObject) {
                    continue;
                }
                object.position.set(body.interpolatedPosition.x, body.interpolatedPosition.y, body.interpolatedPosition.z);
                object.quaternion.set(body.interpolatedQuaternion.x, body.interpolatedQuaternion.y, body.interpolatedQuaternion.z, body.interpolatedQuaternion.w);
            }
        }

        // Cannon checks for collisions only at the end of each step, so a fast object (a hard throw) can jump right
        // over a wall between two frames. After each frame, look along the path every fast object took: if it crossed
        // a static object, put it back in front of it and bounce it off
        guardFastObjects() {
            let system = this.system;
            if (!system || !system.driver || !system.driver.world) {
                return;
            }
            for (let record of this.records) {
                let body = this.getBody(record.entity);
                if (record.component !== 'dynamic-body' || !body || record.held) {
                    continue;
                }
                if (!record.lastPosition) {
                    record.lastPosition = body.position.clone();
                    continue;
                }
                let from = record.lastPosition;
                let to = body.position;
                if (from.distanceTo(to) > body.boundingRadius) {
                    let result = new CANNON.RaycastResult();
                    system.driver.world.raycastClosest(from, to, {
                        collisionFilterMask: AFrameP5.PhysicsManager.STATIC_GROUP,
                        skipBackfaces: true
                    }, result);
                    if (result.hasHit) {
                        // back to just in front of the surface it passed through
                        let direction = to.vsub(from);
                        direction.normalize();
                        let position = result.hitPointWorld.vsub(direction.scale(body.boundingRadius + 0.01));
                        this.setBodyPose(body, position, null);
                        record.entity.tag.object3D.position.set(position.x, position.y, position.z);

                        // bounce off it: reverse the part of the velocity going into the surface
                        let n = result.hitNormalWorld;
                        let into = body.velocity.dot(n);

                        // Cannon never saw this collision, so report it here (to both objects)
                        let hitRecord = null;
                        for (let r of this.records) {
                            if (r.entity.tag === result.body.el) {
                                hitRecord = r;
                                break;
                            }
                        }
                        this.pushCollision(record, result.body, Math.abs(into), result.hitPointWorld);
                        this.pushCollision(hitRecord, body, Math.abs(into), result.hitPointWorld);

                        if (into < 0) {
                            let a = body.material ? body.material.restitution : -1;
                            let b = result.body.material ? result.body.material.restitution : -1;
                            let bounce = a >= 0 && b >= 0 ? a * b : 0.3;
                            body.velocity.vsub(n.scale((1 + bounce) * into), body.velocity);
                        }
                        body.wakeUp();
                    }
                }
                record.lastPosition.copy(body.position);
            }
        }
    }

    // 2026-11-22: GRABBING objects with the VR grip buttons, or the mouse on a desktop. Any entity with the
    // 'grabbable' option can be picked up, moved around and let go:
    //   - squeeze a grip near an object (within reach of your hand), or while your laser points at it
    //   - with the mouse: press on it and drag it around (the mouse wheel moves it nearer / further)
    // Without physics it stays where you let go. With physics: 'dynamic' it's thrown with your hand's speed.
    // grabbable: { snap: ... } makes it a "tool" that's always held the same way, see getSnapOffset.
    // Students never use this class directly - world.setGrab() changes the settings. The World makes one of these the
    // first time something grabbable is added.
    static grab_manager = null;

    static getGrabManager() {
        if (!AFrameP5.grab_manager) {
            AFrameP5.grab_manager = new AFrameP5.GrabManager(AFrameP5.world_instance_reference);
        }
        return AFrameP5.grab_manager;
    }

    static GrabManager = class {

        // how long a snapping tool takes to slide into place in the hand (milliseconds)
        static snapTime = 100;

        // how much hand movement is used to work out how fast something was thrown (milliseconds). A longer window
        // includes the slow start of a swing and makes throws feel weak
        static velocityWindow = 60;

        constructor(world) {
            this.world = world;
            this.near = true;
            this.nearDistance = 0.25;
            this.laser = true;
            this.laserDistance = 10;
            this.hands = 'both';
            this.mouse = true;
            // a real-speed throw feels weak in VR: 2.5 felt right on the Quest
            this.throwScale = 2.5;
            this.mouseThrowScale = 1;
            this.maxThrowSpeed = 15;
            this.highlight = true;

            this.grabbables = [];
            // what each hand is holding: { entity, offset (Matrix4), radius, samples: [{ t, position, quaternion }] }
            // (the mouse holds { entity, radius, samples, mouseDistance, mouseOffset, quaternion } instead)
            this.held = { left: null, right: null, mouse: null };
            // what each hand would grab if the grip was pressed now, and how it found it ('near', 'laser' or 'mouse')
            this.hovered = { left: null, right: null, mouse: null };
            this.hoveredMethod = { left: null, right: null, mouse: null };
            this.targetMethod = { left: null, right: null, mouse: null };
            // the entities that are glowing ('near' or 'far'), and the materials' own glow (see setGlow)
            this.glowing = new Map();
            this.glowOriginals = new WeakMap();

            this.raycaster = new THREE.Raycaster();

            let _this = this;
            // (a World in 'gaze' mode has no hands - the mouse still works)
            if (world.camera.leftHand) {
                for (let handName of ['left', 'right']) {
                    let hand = this.getHand(handName);
                    hand.addEventListener('gripdown', function () { _this.grabWith(handName); });
                    hand.addEventListener('gripup', function () { _this.releaseFrom(handName); });
                }
            }

            // the mouse (only real mouse events on the scene's canvas)
            this.mousePosition = null;
            window.addEventListener('mousemove', function (e) {
                _this.mousePosition = _this.isOnCanvas(e) ? { x: e.clientX, y: e.clientY } : null;
            });
            window.addEventListener('mousedown', function (e) {
                if (e.button === 0 && _this.isOnCanvas(e)) {
                    _this.mousePosition = { x: e.clientX, y: e.clientY };
                    _this.grabWith('mouse');
                }
            });
            window.addEventListener('mouseup', function (e) {
                if (e.button === 0) {
                    _this.releaseFrom('mouse');
                }
            });
            window.addEventListener('wheel', function (e) {
                let h = _this.held.mouse;
                if (h) {
                    h.mouseDistance = Math.min(_this.laserDistance, Math.max(0.3, h.mouseDistance - e.deltaY * 0.002));
                    e.preventDefault();
                }
            }, { passive: false });

            world.scene.setAttribute('aframep5-grab-ticker', '');
        }

        // world.setGrab (see there)
        setSettings(opts) {
            for (let key of ['near', 'nearDistance', 'laser', 'laserDistance', 'hands', 'mouse', 'throwScale', 'mouseThrowScale', 'maxThrowSpeed', 'highlight']) {
                if (key in opts) {
                    this[key] = opts[key];
                }
            }
        }

        add(entity) {
            if (this.grabbables.indexOf(entity) === -1) {
                this.grabbables.push(entity);
            }
        }

        // stop it being grabbable (and drop it, without calling its releaseFunction)
        remove(entity) {
            for (let handName of ['left', 'right', 'mouse']) {
                if (this.held[handName] && this.held[handName].entity === entity) {
                    this.releaseFrom(handName, true);
                }
                if (this.hovered[handName] === entity) {
                    this.hovered[handName] = null;
                }
            }
            if (this.glowing.has(entity)) {
                this.setGlow(entity, null);
                this.glowing.delete(entity);
            }
            let i = this.grabbables.indexOf(entity);
            if (i !== -1) {
                this.grabbables.splice(i, 1);
            }
        }

        // entity.setGrabbable(value): true, false or new options (a held tool slides into its new place in the hand)
        setGrabbable(entity, value) {
            entity.grabbable = value || false;
            if (!entity.grabbable) {
                this.remove(entity);
                return;
            }
            if (entity.tag.isConnected) {
                this.add(entity);
            }
            let handName = this.getHoldingHand(entity);
            let opts = this.getOptions(entity);
            if (opts.snap && (handName === 'left' || handName === 'right')) {
                let h = this.held[handName];
                h.snapFrom = h.offset.clone();
                h.snap = this.getSnapOffset(this.getHand(handName), entity.tag.object3D, opts);
                h.snapStart = null;
            }
        }

        getOptions(entity) {
            return typeof entity.grabbable === 'object' ? entity.grabbable : {};
        }

        getHand(handName) {
            return handName === 'left' ? this.world.camera.leftHand : this.world.camera.rightHand;
        }

        handEnabled(handName) {
            if (handName === 'mouse') {
                return this.mouse && !AFrameP5.isXRPresenting();
            }
            return !!this.world.camera.leftHand && (this.hands === 'both' || this.hands === handName);
        }

        isOnCanvas(e) {
            return !!this.world.scene.canvas && e.target === this.world.scene.canvas;
        }

        isHeld(entity) {
            return this.getHoldingHand(entity) !== false;
        }

        // 'left', 'right', 'mouse' or false
        getHoldingHand(entity) {
            for (let handName of ['left', 'right', 'mouse']) {
                if (this.held[handName] && this.held[handName].entity === entity) {
                    return handName;
                }
            }
            return false;
        }

        // the speed and spin (world space) the held entity would be thrown with right now
        getHeldVelocity(entity) {
            let handName = this.getHoldingHand(entity);
            if (!handName) {
                return { velocity: new THREE.Vector3(), angularVelocity: new THREE.Vector3() };
            }
            return this.computeVelocity(this.held[handName].samples, handName === 'mouse' ? this.mouseThrowScale : this.throwScale);
        }

        // point our raycaster from the camera through the mouse pointer
        setMouseRay() {
            if (!this.mousePosition || !AFrameP5.setRayFromMouse(this.world, this.mousePosition.x, this.mousePosition.y, this.raycaster.ray)) {
                return false;
            }
            // (raycasting against sprites needs to know the camera)
            this.raycaster.camera = this.world.scene.camera;
            this.raycaster.near = 0;
            this.raycaster.far = this.laserDistance;
            return true;
        }

        // point our raycaster along the hand's laser (the hand's own raycaster, or its pointer frame)
        setLaserRay(hand) {
            if (!AFrameP5.setRayFromHand(hand, this.raycaster.ray)) {
                return false;
            }
            this.raycaster.near = 0;
            this.raycaster.far = this.laserDistance;
            return true;
        }

        // can it be grabbed right now? (it's on the page and visible)
        isAvailable(entity) {
            return entity.tag.isConnected && entity.tag.object3D.visible;
        }

        // which grabbable would this hand pick up right now? (near first, then laser)
        // this.targetMethod[handName] says which one found it: 'near', 'laser', 'mouse' or null
        findTarget(handName) {
            this.targetMethod[handName] = null;
            if (handName === 'mouse') {
                if (!this.setMouseRay()) {
                    return null;
                }
                let hit = this.raycastGrabbables();
                if (hit) {
                    this.targetMethod.mouse = 'mouse';
                    this.mouseHit = hit;
                    return hit.entity;
                }
                return null;
            }
            let hand = this.getHand(handName);
            hand.object3D.updateWorldMatrix(true, false);

            if (this.near) {
                let handPosition = new THREE.Vector3().setFromMatrixPosition(hand.object3D.matrixWorld);
                let box = new THREE.Box3();
                let best = null;
                let bestDistance = this.nearDistance;
                for (let entity of this.grabbables) {
                    if (!this.isAvailable(entity)) {
                        continue;
                    }
                    box.setFromObject(entity.tag.object3D);
                    let d = box.distanceToPoint(handPosition);
                    if (d <= bestDistance) {
                        best = entity;
                        bestDistance = d;
                    }
                }
                if (best) {
                    this.targetMethod[handName] = 'near';
                    return best;
                }
            }

            if (this.laser && this.setLaserRay(hand)) {
                let hit = this.raycastGrabbables();
                if (hit) {
                    this.targetMethod[handName] = 'laser';
                    return hit.entity;
                }
            }
            return null;
        }

        // the first grabbable along our raycaster's ray: { entity, point, distance } or null
        raycastGrabbables() {
            let objects = [];
            for (let entity of this.grabbables) {
                if (this.isAvailable(entity)) {
                    objects.push(entity.tag.object3D);
                }
            }
            let hits = this.raycaster.intersectObjects(objects, true);
            for (let hit of hits) {
                let entity = this.entityFromObject(hit.object);
                if (entity) {
                    return { entity: entity, point: hit.point, distance: hit.distance };
                }
            }
            return null;
        }

        // walk up from a three.js object to the grabbable entity it belongs to
        entityFromObject(object) {
            for (let o = object; o; o = o.parent) {
                for (let entity of this.grabbables) {
                    if (entity.tag.object3D === o) {
                        return entity;
                    }
                }
            }
            return null;
        }

        grabWith(handName) {
            if (!this.handEnabled(handName) || this.held[handName]) {
                return;
            }
            let entity = this.findTarget(handName);
            if (!entity) {
                return;
            }

            // grabbing something another hand holds moves it to this hand
            for (let otherHand of ['left', 'right', 'mouse']) {
                if (otherHand !== handName && this.held[otherHand] && this.held[otherHand].entity === entity) {
                    this.held[otherHand] = null;
                    this.markHeld(entity, otherHand, false);
                    if (otherHand === 'mouse') {
                        AFrameP5.resumeMouseLook();
                    }
                }
            }

            let object = entity.tag.object3D;
            object.updateWorldMatrix(true, false);
            // how big it is (the radius of a ball around it), so it stops that far from walls
            let radius = new THREE.Box3().setFromObject(object).getBoundingSphere(new THREE.Sphere()).radius;

            if (handName === 'mouse') {
                // the mouse keeps the spot you pressed under the pointer, at the same distance, without turning it
                let center = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
                this.held.mouse = {
                    entity: entity, radius: radius, samples: [],
                    mouseDistance: this.mouseHit.distance,
                    mouseOffset: center.sub(this.mouseHit.point),
                    quaternion: object.getWorldQuaternion(new THREE.Quaternion())
                };
                // dragging with the mouse shouldn't turn the camera
                AFrameP5.pauseMouseLook();
            }
            else {
                // remember where the object is relative to the hand, so it keeps that position and angle while held
                let hand = this.getHand(handName);
                hand.object3D.updateWorldMatrix(true, false);
                let offset = new THREE.Matrix4().copy(hand.object3D.matrixWorld).invert().multiply(object.matrixWorld);
                this.held[handName] = { entity: entity, offset: offset, radius: radius, samples: [] };

                // a tool slides from there into its own place in the hand (see tock)
                let opts = this.getOptions(entity);
                if (opts.snap) {
                    this.held[handName].snap = this.getSnapOffset(hand, object, opts);
                    this.held[handName].snapFrom = offset;
                    this.held[handName].snapStart = null;
                }
                this.markHeld(entity, handName, true);
            }

            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.grabbed(entity);
            }
            if (entity.grabFunction) {
                try {
                    entity.grabFunction(entity, handName);
                }
                catch (err) {
                    console.error('Error in grabFunction:', err);
                }
            }
        }

        // quiet: don't call the releaseFunction (when the entity is removed from the world)
        releaseFrom(handName, quiet = false) {
            let _this = this;
            let h = this.held[handName];
            if (!h) {
                return;
            }
            this.held[handName] = null;
            this.markHeld(h.entity, handName, false);
            if (handName === 'mouse') {
                // turn mouse look back on after this mouseup event is over. A-Frame's look-controls swaps its event
                // listeners whenever its settings change, so changing them now (during the mouseup) would make it
                // miss the release - and the camera would keep following the mouse until the next click
                setTimeout(function () {
                    if (!_this.held.mouse) {
                        AFrameP5.resumeMouseLook();
                    }
                }, 0);
            }
            let v = this.computeVelocity(h.samples, handName === 'mouse' ? this.mouseThrowScale : this.throwScale);

            let physics = AFrameP5.physics_manager;
            let record = physics ? physics.getRecord(h.entity) : null;
            if (record && record.held) {
                // physics takes over: it flies off with the hand's speed
                physics.released(h.entity, v.velocity, v.angularVelocity);
            }
            else {
                // it stays where it was let go: copy that into the entity, so getX() etc. are right again
                let object = h.entity.tag.object3D;
                let r = new THREE.Euler().setFromQuaternion(object.quaternion, 'YXZ');
                h.entity.setPosition(object.position.x, object.position.y, object.position.z);
                h.entity.setRotation(THREE.MathUtils.radToDeg(r.x), THREE.MathUtils.radToDeg(r.y), THREE.MathUtils.radToDeg(r.z));
            }

            if (h.entity.releaseFunction && !quiet) {
                try {
                    h.entity.releaseFunction(h.entity, handName, { x: v.velocity.x, y: v.velocity.y, z: v.velocity.z });
                }
                catch (err) {
                    console.error('Error in releaseFunction:', err);
                }
            }
        }

        // a held object doesn't block its own hand's laser (see AFrameP5.refreshClickTargets)
        markHeld(entity, handName, on) {
            if (handName !== 'left' && handName !== 'right') {
                return;
            }
            entity.tag.classList.toggle('aframep5-held-' + handName, on);
            AFrameP5.refreshClickTargets(entity.tag);
        }

        // where a tool sits in the hand. Build the tool along its y axis (like a standing Cylinder), with the spot
        // the hand holds at 0, 0, 0. Then:
        //   snap: 'angled' (or true)  it points up and forward out of your fist (45 degrees), like a bat or a sword
        //                             (this felt the most natural on the Quest)
        //   snap: 'up'                it points straight up out of your fist (at 90 degrees to the laser), like a torch
        //   snap: 'forward'           it points along your laser, like a wand, a pointer or a pool cue
        // x, y, z (meters) and rotationX/Y/Z (degrees) move and turn it from there. (The mouse ignores snap)
        getSnapOffset(hand, object, opts) {
            let frame = hand.pointerFrame ? hand.pointerFrame.object3D : hand.object3D;
            frame.updateWorldMatrix(true, false);
            let d = THREE.MathUtils.degToRad;
            // the pointer frame's y axis is up out of the fist, its -z axis is the laser. 'angled' tips the tool's y
            // axis halfway over towards the laser, 'forward' all the way onto it. Then the tool's own rotations are added
            let tilt = { up: 0, forward: 90 }[opts.snap];
            if (tilt === undefined) {
                tilt = 45;
            }
            let quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), d(-tilt));
            quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(d(opts.rotationX || 0), d(opts.rotationY || 0), d(opts.rotationZ || 0), 'YXZ')));
            let place = new THREE.Matrix4().compose(
                new THREE.Vector3(opts.x || 0, opts.y || 0, opts.z || 0),
                quaternion,
                object.getWorldScale(new THREE.Vector3())
            );
            let frameInHand = new THREE.Matrix4().copy(hand.object3D.matrixWorld).invert().multiply(frame.matrixWorld);
            return frameInHand.multiply(place);
        }

        // slide a tool from where it was grabbed to its place in the hand, over snapTime
        easeSnap(h, time) {
            if (h.snapStart === null) {
                h.snapStart = time;
            }
            let t = Math.min(1, (time - h.snapStart) / AFrameP5.GrabManager.snapTime);
            let a = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
            let b = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
            h.snapFrom.decompose(a.p, a.q, a.s);
            h.snap.decompose(b.p, b.q, b.s);
            h.offset.compose(a.p.lerp(b.p, t), a.q.slerp(b.q, t), b.s);
            if (t >= 1) {
                h.offset.copy(h.snap);
                h.snap = null;
            }
        }

        // every frame: move held objects with their hands, and light up what each hand could grab
        tock(time) {
            let holder = this.world.camera.holder.object3D;
            holder.updateWorldMatrix(true, false);
            let holderInverse = new THREE.Matrix4().copy(holder.matrixWorld).invert();
            let presenting = AFrameP5.isXRPresenting();

            for (let handName of ['left', 'right', 'mouse']) {
                let h = this.held[handName];
                if (!h) {
                    // what would this hand grab? (hands only in VR - on a desktop they sit at the user's feet; the
                    // mouse only outside VR)
                    let active = handName === 'mouse' ? this.handEnabled('mouse') && this.mousePosition : presenting && this.handEnabled(handName);
                    let target = active ? this.findTarget(handName) : null;
                    this.hovered[handName] = target;
                    this.hoveredMethod[handName] = target ? this.targetMethod[handName] : null;
                    continue;
                }
                this.hovered[handName] = null;

                let object = h.entity.tag.object3D;
                let m;
                if (handName === 'mouse') {
                    // the spot under the pointer, at the grab distance (the mouse wheel changes it)
                    if (this.setMouseRay()) {
                        h.target = this.raycaster.ray.origin.clone().addScaledVector(this.raycaster.ray.direction, h.mouseDistance).add(h.mouseOffset);
                    }
                    if (!h.target) {
                        h.target = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
                    }
                    m = new THREE.Matrix4().compose(h.target, h.quaternion, object.getWorldScale(new THREE.Vector3()));
                }
                else {
                    // move the held object along with the hand: object = hand * offset
                    let hand = this.getHand(handName);
                    hand.object3D.updateWorldMatrix(true, false);
                    if (h.snap) {
                        this.easeSnap(h, time);
                    }
                    m = new THREE.Matrix4().multiplyMatrices(hand.object3D.matrixWorld, h.offset);
                }
                // then stop it at walls, and turn it into the parent's space
                this.limitByObstacles(h.entity, m, h.radius);
                if (object.parent) {
                    object.parent.updateWorldMatrix(true, false);
                    m.premultiply(new THREE.Matrix4().copy(object.parent.matrixWorld).invert());
                }
                m.decompose(object.position, object.quaternion, new THREE.Vector3());
                object.updateWorldMatrix(false, false);

                // remember where the object was, relative to the camera rig. Measuring in the rig's space means that
                // snap turns and walking with the thumbstick don't count as throwing the object
                let local = new THREE.Matrix4().multiplyMatrices(holderInverse, object.matrixWorld);
                let sample = { t: time, position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
                local.decompose(sample.position, sample.quaternion, new THREE.Vector3());
                h.samples.push(sample);
                // keep one sample older than the window, so the velocity covers the whole window
                while (h.samples.length > 2 && time - h.samples[1].t > AFrameP5.GrabManager.velocityWindow) {
                    h.samples.shift();
                }
            }
            this.updateGlow();
        }

        // what a held object can't be moved through: solid entities (walls) and static or kinematic physics objects
        getObstacles(heldEntity) {
            let found = new Set();
            let candidates = AFrameP5.solidEntities.slice();
            if (AFrameP5.physics_manager) {
                for (let record of AFrameP5.physics_manager.records) {
                    if (record.component === 'static-body' && !record.sensor) {
                        candidates.push(record.entity);
                    }
                }
            }
            for (let entity of candidates) {
                if (entity.tag.isConnected && !entity.tag.contains(heldEntity.tag) && !heldEntity.tag.contains(entity.tag) && !this.isHeld(entity)) {
                    found.add(entity.tag.object3D);
                }
            }
            return Array.from(found);
        }

        // m is where the hand wants the object (world space). If the straight path from where the object is now to
        // there hits a wall, the object stops short of it (and slides along it), and lags behind the hand until the
        // hand comes back
        limitByObstacles(entity, m, radius) {
            let obstacles = this.getObstacles(entity);
            if (obstacles.length === 0) {
                return;
            }
            let from = new THREE.Vector3().setFromMatrixPosition(entity.tag.object3D.matrixWorld);
            let to = new THREE.Vector3().setFromMatrixPosition(m);
            let allowed = this.sweep(obstacles, from, to, radius);
            if (allowed.blocked) {
                // slide along the wall: keep the part of the leftover movement that runs along its surface
                let leftover = new THREE.Vector3().subVectors(to, allowed.position);
                leftover.addScaledVector(allowed.normal, -leftover.dot(allowed.normal));
                let slide = this.sweep(obstacles, allowed.position, allowed.position.clone().add(leftover), radius);
                m.setPosition(slide.position);
            }
        }

        // move a ball of this radius from 'from' towards 'to', stopping before the first obstacle in the way
        sweep(obstacles, from, to, radius) {
            let direction = new THREE.Vector3().subVectors(to, from);
            let distance = direction.length();
            if (distance < 0.00001) {
                return { position: to.clone(), blocked: false };
            }
            direction.divideScalar(distance);
            this.raycaster.ray.origin.copy(from);
            this.raycaster.ray.direction.copy(direction);
            this.raycaster.near = 0;
            this.raycaster.far = distance + radius;
            let hits = this.raycaster.intersectObjects(obstacles, true);
            if (hits.length === 0 || !hits[0].face) {
                return { position: to.clone(), blocked: false };
            }
            let hit = hits[0];
            let normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
            let travel = Math.max(0, hit.distance - radius);
            return { position: from.clone().addScaledVector(direction, travel), blocked: true, normal: normal };
        }

        // average speed and spin over the sample window, turned from the rig's space into world space
        computeVelocity(samples, throwScale) {
            let velocity = new THREE.Vector3();
            let angularVelocity = new THREE.Vector3();
            if (samples.length < 2) {
                return { velocity: velocity, angularVelocity: angularVelocity };
            }
            let first = samples[0];
            let last = samples[samples.length - 1];
            let dt = (last.t - first.t) / 1000;
            if (dt <= 0) {
                return { velocity: velocity, angularVelocity: angularVelocity };
            }

            let holderQuaternion = new THREE.Quaternion();
            this.world.camera.holder.object3D.getWorldQuaternion(holderQuaternion);

            velocity.subVectors(last.position, first.position).divideScalar(dt);
            velocity.applyQuaternion(holderQuaternion).multiplyScalar(throwScale);
            if (velocity.length() > this.maxThrowSpeed) {
                velocity.setLength(this.maxThrowSpeed);
            }

            // the turn between the first and last sample, as an axis and an angle
            let dq = new THREE.Quaternion().copy(last.quaternion).multiply(first.quaternion.clone().invert());
            if (dq.w < 0) {
                dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
            }
            let angle = 2 * Math.acos(Math.min(1, dq.w));
            let s = Math.sqrt(1 - dq.w * dq.w);
            if (s > 0.0001) {
                angularVelocity.set(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(angle / dt);
                angularVelocity.applyQuaternion(holderQuaternion);
            }
            return { velocity: velocity, angularVelocity: angularVelocity };
        }

        // things glow when a hand could grab them: white when they're within reach, yellow when the laser (or the
        // mouse) points at them
        updateGlow() {
            let wanted = new Map();
            if (this.highlight) {
                for (let handName of ['left', 'right', 'mouse']) {
                    let entity = this.hovered[handName];
                    if (entity && !this.isHeld(entity)) {
                        let kind = this.hoveredMethod[handName] === 'near' ? 'near' : 'far';
                        if (kind === 'near' || !wanted.has(entity)) {
                            wanted.set(entity, kind);
                        }
                    }
                }
            }
            for (let [entity, kind] of this.glowing) {
                if (wanted.get(entity) !== kind) {
                    this.setGlow(entity, null);
                }
            }
            for (let [entity, kind] of wanted) {
                if (this.glowing.get(entity) !== kind) {
                    this.setGlow(entity, kind);
                }
            }
            this.glowing = wanted;
        }

        // light up every part of an entity (containers and models too) with its materials' glow (emissive), or put
        // their own glow back (kind null)
        setGlow(entity, kind) {
            let originals = this.glowOriginals;
            entity.tag.object3D.traverse(function (o) {
                if (!o.isMesh || !o.material) {
                    return;
                }
                for (let material of Array.isArray(o.material) ? o.material : [o.material]) {
                    if (!material.emissive) {
                        continue;
                    }
                    if (kind && !originals.has(material)) {
                        originals.set(material, material.emissive.clone());
                    }
                    if (kind === 'near') {
                        material.emissive.setRGB(0.3, 0.3, 0.3);
                    }
                    else if (kind) {
                        material.emissive.setRGB(0.3, 0.25, 0);
                    }
                    else if (originals.has(material)) {
                        material.emissive.copy(originals.get(material));
                        originals.delete(material);
                    }
                }
            });
        }
    }

    // 2026-11-22: physics-aware position / rotation getters and setters (see initializerSettersAndGetters). They
    // normally work from remembered values (this.x, this.rotationY ...), but the physics engine moves 'dynamic'
    // objects by itself. So for those, the getters read where the object really is, and the setters put it somewhere
    // new and stop it there. (To move something with your own code every frame, it shouldn't be 'dynamic')
    static addPhysicsMethods(entity) {
        let moving = function (e) {
            return e.physics === 'dynamic' && AFrameP5.physics_manager && AFrameP5.physics_manager.getBody(e);
        };
        // copy where the object really is into the remembered values
        let refresh = function (e) {
            let object = e.tag.object3D;
            let r = new THREE.Euler().setFromQuaternion(object.quaternion, 'YXZ');
            e.x = object.position.x;
            e.y = object.position.y;
            e.z = object.position.z;
            e.rotationX = THREE.MathUtils.radToDeg(r.x);
            e.rotationY = THREE.MathUtils.radToDeg(r.y);
            e.rotationZ = THREE.MathUtils.radToDeg(r.z);
        };
        // (a hand moves a held object by itself too, with or without physics)
        let held = function (e) {
            return AFrameP5.grab_manager && AFrameP5.grab_manager.isHeld(e);
        };
        let getters = ['getX', 'getY', 'getZ', 'getPosition', 'getRotationX', 'getRotationY', 'getRotationZ'];
        for (let name of getters) {
            let original = entity[name];
            if (!original) {
                continue;
            }
            entity[name] = function () {
                if (moving(this) || held(this)) {
                    refresh(this);
                }
                return original.apply(this, arguments);
            };
        }
        let setters = ['setPosition', 'setX', 'setY', 'setZ', 'nudge', 'constrainPosition',
            'setRotation', 'rotateX', 'rotateY', 'rotateZ', 'spinX', 'spinY', 'spinZ'];
        for (let name of setters) {
            let original = entity[name];
            if (!original) {
                continue;
            }
            entity[name] = function () {
                if (!moving(this)) {
                    return original.apply(this, arguments);
                }
                // start from where it really is (so nudge and spin work), then put the body there
                refresh(this);
                let result = original.apply(this, arguments);
                AFrameP5.physics_manager.teleport(this, this.x, this.y, this.z, this.rotationX, this.rotationY, this.rotationZ);
                return result;
            };
        }

        // speed and direction (meters per second)
        entity.setVelocity = function (x, y, z) {
            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.setVelocity(this, x, y, z);
            }
        };
        entity.getVelocity = function () {
            return AFrameP5.physics_manager ? AFrameP5.physics_manager.getVelocity(this) : { x: 0, y: 0, z: 0 };
        };
        // a sudden push (like a kick), optionally at a point in the world such as hit.point3d from a clickFunction
        entity.applyImpulse = function (x, y, z, point) {
            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.applyImpulse(this, x, y, z, point);
            }
        };
        // 2026-11-22: beginner-friendly pushes and throws (speeds in meters per second, no vector math needed)
        // push(speed, hit): push it away from the user (at the clicked spot, if you pass hit from a clickFunction)
        entity.push = function (speed, hit) {
            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.push(this, speed, hit);
            }
        };
        // throwTo(x, y, z, speed): throw it from where it is so it lands on x, y, z
        entity.throwTo = function (x, y, z, speed) {
            if (AFrameP5.physics_manager) {
                AFrameP5.physics_manager.throwTo(this, x, y, z, speed);
            }
        };
        entity.getPhysics = function () {
            return this.physics;
        };

        // 2026-11-22: grabbing (see AFrameP5.GrabManager)
        // isHeld(): is a hand (or the mouse) holding it right now?
        entity.isHeld = function () {
            return !!held(this);
        };
        // setGrabbable(true / false / options such as { snap: 'up' }): a held tool slides into its new place
        entity.setGrabbable = function (value) {
            if (value || AFrameP5.grab_manager) {
                AFrameP5.getGrabManager().setGrabbable(this, value);
            }
            else {
                this.grabbable = false;
            }
        };
        entity.getGrabbable = function () {
            return this.grabbable;
        };
        for (let property of ['mass', 'bounce', 'friction']) {
            let name = property.charAt(0).toUpperCase() + property.slice(1);
            entity['set' + name] = function (v) {
                this.opts[property] = v;
                if (AFrameP5.physics_manager) {
                    AFrameP5.physics_manager.setMaterial(this, property, v);
                }
            };
            entity['get' + name] = function () {
                let record = AFrameP5.physics_manager ? AFrameP5.physics_manager.getRecord(this) : null;
                if (record) {
                    return record[property];
                }
                let defaults = { mass: 1, bounce: 0.4, friction: 0.1 };
                return this.opts[property] !== undefined ? this.opts[property] : defaults[property];
            };
        }
    }

} // end AFrameP5