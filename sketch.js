let world;
let satellite;
let angle = 0;

function setup() {
  noCanvas();
  world = new AFrameP5.World('VRScene');
  world.setUserPosition(0, 1.6, 5);
  world.setWASDAcceleration(25);
  world.setClickOnRelease(true);

  // 1. Build the room using boxes.
  let wall = [35, 52, 58];
  let gold = [165, 133, 75];
  addBox(0, -0.1, 0, 10, 0.2, 12, [141, 107, 79], 0, true);
  addBox(0, 2.25, -6, 10, 4.5, 0.2, wall, 0, true);
  addBox(0, 2.25, 6, 10, 4.5, 0.2, wall, 0, true);
  addBox(-5, 2.25, 0, 0.2, 4.5, 12, wall, 0, true);
  addBox(5, 2.25, 0, 0.2, 4.5, 12, wall, 0, true);
  addBox(0, 4.55, 0, 10, 0.1, 12, [222, 212, 194]);

  // Wooden floorboards and decorative wall trim.
  for (let x = -4.5; x < 5; x += 0.5) {
    addBox(x, 0.003, 0, 0.012, 0.008, 11.8, [108, 80, 58]);
  }
  for (let y of [0.15, 3.85]) {
    addBox(0, y, -5.85, 9.8, 0.045, 0.06, gold);
    addBox(0, y, 5.85, 9.8, 0.045, 0.06, gold);
    addBox(-4.85, y, 0, 0.06, 0.045, 11.7, gold);
    addBox(4.85, y, 0, 0.06, 0.045, 11.7, gold);
  }
  // Ceiling light panels (decorative bright surfaces).
  for (let z of [-3, 3]) {
    addBox(0, 4.43, z, 3.4, 0.06, 0.6, [250, 232, 193]);
  }

  // 2. Add the six pictures. Width / height follow each image's ratio.
  // The last three arguments locate and rotate a picture on its wall.
  
addArtwork('clouds', '01 / Above the Clouds',
  'Somewhere between the earth and the unknown, curiosity takes flight.',
  3.22, 2.1, -4.83, 2.6, 90);

addArtwork('moon', '02 / The Lunar Surface',
  'A silent world, carrying the scars of time.',
  1.92, 2.1, -4.83, -2.6, 90);

addArtwork('earth', '03 / Earth and Moon',
  'Two celestial bodies suspended in an eternal conversation.',
  2.86, 2.1, -2.4, -5.83, 0);

addArtwork('eclipse', '04 / The Eclipse',
  'A fleeting moment where darkness and light become one.',
  2.60, 2.1, 2.4, -5.83, 0);

addArtwork('hiddenmoon', '05 / The Hidden Moon',
  'Even in darkness, the Moon holds the promise of light.',
  1.54, 2.1, 4.83, -2.6, -90);

addArtwork('dreamer', '06 / The Celestial Dreamer',
  'Lost among the stars, she carries the universe within her.',
  1.43, 2.1, 4.83, 2.6, -90);

  
addText('BEYOND THE CANVAS', 0, 3.52, -5.75, 0, 3.2);
addText('THE SKY', -4.76, 3.52, 0, 90, 2.5);
addText('CELESTIAL DREAMS', 4.76, 3.52, 0, -90, 2.5);


// Decorative museum door
let doorWood = [75, 48, 32];
let doorGold = [165, 133, 75];
let doorPanel = [105, 72, 47];

// Outer door frame
addBox(0, 1.65, 5.80, 2.6, 3.3, 0.16, doorGold);

// Dark wooden door
addBox(0, 1.60, 5.68, 2.4, 3.2, 0.12, doorWood);

// Decorative wooden panels
for (let x of [-0.60, 0.60]) {
  addBox(x, 2.15, 5.59, 1.02, 1.65, 0.06, doorGold);
  addBox(x, 2.15, 5.54, 0.94, 1.57, 0.05, doorPanel);

  addBox(x, 0.65, 5.59, 1.02, 0.95, 0.06, doorGold);
  addBox(x, 0.65, 5.54, 0.94, 0.87, 0.05, doorPanel);
}

// Line separating the two doors
addBox(0, 1.60, 5.60, 0.035, 3.2, 0.04, [30, 20, 15]);

// Golden door handles
for (let x of [-0.15, 0.15]) {
  world.add(new AFrameP5.Sphere({
    x: x,
    y: 1.35,
    z: 5.47,
    radius: 0.065,
    red: 205,
    green: 176,
    blue: 111
  }));
}

// Decorative top frame
addBox(0, 3.32, 5.67, 2.85, 0.12, 0.22, doorGold);


  
  // 3. A small original, animated orbital sculpture.
  addBox(0, 0.45, -0.5, 1.2, 0.9, 1.2, [49, 50, 51], 0, true);
  addBox(0, 0.93, -0.5, 1.32, 0.06, 1.32, gold);
  world.add(new AFrameP5.Sphere({x: 0, y: 1.7, z: -0.5, radius: 0.33, red: 236, green: 213, blue: 155}));
  world.add(new AFrameP5.Torus({x: 0, y: 1.7, z: -0.5, radius: 0.75, radiusTubular: 0.015, rotationX: 90, red: 205, green: 176, blue: 111}));
  satellite = new AFrameP5.Sphere({x: 0.75, y: 1.7, z: -0.5, radius: 0.11, red: 178, green: 199, blue: 211});
  world.add(satellite);
  addText('07 / ORBIT', 0, 0.65, 0.13, 0, 0.65);
}

function draw() {
  // Move the small planet around the central sphere.
  if (satellite) {
    angle += 0.012;
    satellite.setPosition(0.75 * cos(angle), 1.7, -0.5 + 0.75 * sin(angle));
  }
}

// Reusable helper for creating a rectangular 3D object.
function addBox(x, y, z, w, h, d, rgb, rotation = 0, solid = false) {
  let box = new AFrameP5.Box({x: x, y: y, z: z, width: w, height: h, depth: d,
    red: rgb[0], green: rgb[1], blue: rgb[2], rotationY: rotation, shader: 'flat', solid: solid});
  world.add(box);
  return box;
}

// Reusable helper for writing labels inside the gallery.
function addText(message, x, y, z, rotation, size) {
  world.add(new AFrameP5.Text({text: message, x: x, y: y, z: z,
    rotationY: rotation, scaleX: size, scaleY: size, scaleZ: size,
    red: 244, green: 230, blue: 203}));
}

// Each artwork has a frame, a textured plane and a short caption.
function addArtwork(asset, title, description, w, h, x, z, rotation) {
  let dx = Math.sin(rotation * Math.PI / 180);
  let dz = Math.cos(rotation * Math.PI / 180);
  let y = 2.15;
  addBox(x, y, z, w + 0.15, h + 0.15, 0.07, [165, 133, 75], rotation);
  addBox(x + dx * 0.04, y, z + dz * 0.04, w + 0.05, h + 0.05, 0.025, [61, 44, 28], rotation);
  let picture = new AFrameP5.Plane({x: x + dx * 0.065, y: y, z: z + dz * 0.065,
    width: w, height: h, rotationY: rotation, asset: asset, shader: 'flat',
    clickFunction: function() {
      document.getElementById('art-title').textContent = title;
      document.getElementById('art-description').textContent = description;
    }
  });
  world.add(picture);
  addText(title, x + dx * 0.07, y - h / 2 - 0.22, z + dz * 0.07, rotation, 1.40);
  addText(description, x + dx * 0.07, y - h / 2 - 0.42, z + dz * 0.07, rotation, 1.15);
}