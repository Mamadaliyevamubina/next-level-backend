# 1 | 1 | Physical quantities and estimates
## What to know
- Every physical quantity is a **number and a unit**. "5" means nothing; "5 m" is a length.
- An estimate question asks for the right size, not the exact value. Choose the option with the right power of ten.

## Sizes worth remembering

| Thing | About |
|---|---|
| Mass of an adult | 70 kg |
| Mass of an apple | 0.1 kg, so its weight is about 1 N |
| Mass of a car | 1000 kg |
| Height of a room | 3 m |
| Walking speed | 1.5 m s⁻¹ |
| Car on a motorway | 30 m s⁻¹ |
| Speed of sound in air | 330 m s⁻¹ |
| Density of air | 1.2 kg m⁻³ |
| Density of water | 1000 kg m⁻³ |
| Atmospheric pressure | 1 × 10⁵ Pa |
| Wavelength of visible light | 400 to 700 nm |
| Diameter of an atom | 10⁻¹⁰ m |
| Diameter of a nucleus | 10⁻¹⁵ to 10⁻¹⁴ m |

## Worked example
*Estimate the kinetic energy of a running adult.* Take m = 70 kg and v = 5 m s⁻¹. Then E = ½ × 70 × 5² ≈ 900 J, so about 10³ J.

## Common mistakes
- Mixing up mass (kg) and weight (N).
- Forgetting that an area in cm² is 10⁻⁴ m², and a volume in cm³ is 10⁻⁶ m³.

# 1 | 2 | SI units and checking equations
## Base quantities

| Quantity | Unit |
|---|---|
| mass | kilogram, kg |
| length | metre, m |
| time | second, s |
| current | ampere, A |
| temperature | kelvin, K |

All other units are **derived**: products or quotients of these.

## Derived units in base units
Start from an equation you know.
- Force: F = ma, so N = kg m s⁻²
- Energy: W = Fs, so J = kg m² s⁻²
- Power: P = W/t, so W = kg m² s⁻³
- Pressure: p = F/A, so Pa = kg m⁻¹ s⁻²
- Charge: Q = It, so C = A s
- Potential difference: V = W/Q, so V = kg m² s⁻³ A⁻¹
- Resistance: R = V/I, so Ω = kg m² s⁻³ A⁻²

## Prefixes

| p | n | μ | m | c | d | k | M | G | T |
|---|---|---|---|---|---|---|---|---|---|
| 10⁻¹² | 10⁻⁹ | 10⁻⁶ | 10⁻³ | 10⁻² | 10⁻¹ | 10³ | 10⁶ | 10⁹ | 10¹² |

## Is an equation homogeneous?
An equation is homogeneous when **every term has the same base units**. If it is not homogeneous, it is wrong. If it is homogeneous, it may still be wrong: a number such as ½ has no unit, so this check cannot find a wrong number.

## Worked example
*The drag on a sphere is F = k r v. Find the base units of k.* k = F/(rv), so its units are kg m s⁻² ÷ (m × m s⁻¹) = **kg m⁻¹ s⁻¹**.

## Common mistakes
- Writing the newton or the joule when the question asks for base units.
- Using the gram as the base unit of mass. It is the kilogram.

# 1 | 3 | Errors and uncertainties
## Two kinds of error
- **Systematic error**: every reading is wrong by the same amount or in the same way, for example a zero error on a micrometer. Repeating the reading does not help. Correct the instrument or the value.
- **Random error**: readings scatter on both sides of the true value, for example because of reaction time. Repeating and taking the mean makes its effect smaller.

![Accurate means near the true value. Precise means close together.](figure-target)

## Precision and accuracy
- **Accurate**: close to the true value. Systematic errors spoil it.
- **Precise**: the repeated readings are close to each other. Random errors spoil it.

A set of readings can be precise and still not accurate.

## Combining uncertainties

| Calculation | What to add |
|---|---|
| y = a + b or y = a − b | **absolute** uncertainties |
| y = ab or y = a/b | **percentage** uncertainties |
| y = aⁿ | percentage uncertainty multiplied by n |

Percentage uncertainty = (absolute uncertainty ÷ value) × 100%.

## Worked example
*A wire has diameter 0.50 ± 0.01 mm. Find the percentage uncertainty in its cross-sectional area.* The diameter has 0.01/0.50 = 2%. The area depends on d², so its uncertainty is 2 × 2% = **4%**.

Then give the result with the absolute uncertainty to one significant figure, and the value to the same decimal place, for example (1.96 ± 0.08) × 10⁻⁷ m².

## Common mistakes
- Subtracting uncertainties when values are subtracted. They are always added.
- Forgetting to double the percentage for a square, or to halve it for a square root.

# 1 | 4 | Scalars and vectors
## What to know
- A **scalar** has only size: distance, speed, mass, time, energy, power, temperature, pressure.
- A **vector** has size and direction: displacement, velocity, acceleration, force, weight, momentum.

![A force F and its two parts at right angles](figure-components)

## Adding and subtracting
- Draw the vectors **tip to tail**. The resultant goes from the start of the first to the end of the last.
- At right angles use Pythagoras: R = √(a² + b²), and tan θ gives the direction.
- To subtract b, add the vector that points the opposite way: a − b = a + (−b). A **change in velocity** is always final minus initial.

## Components
A vector F at angle θ to the horizontal has
- horizontal component F cos θ
- vertical component F sin θ

The component **next to** the angle takes the cosine. On a slope at angle θ, weight W has the component W sin θ down the slope and W cos θ into the slope.

## Worked example
*A ball moves east at 3.0 m s⁻¹, then north at 4.0 m s⁻¹. Find the change in its velocity.* The change is 4.0 north plus 3.0 west. Its size is √(3.0² + 4.0²) = **5.0 m s⁻¹**, pointing north-west, 37° west of north.

## Common mistakes
- Giving only the size of a vector when the question also asks for the direction.
- Measuring the angle from the wrong line.

# 2 | 5 | Motion graphs
## Definitions
- **Displacement**: distance in a stated direction.
- **Speed**: rate of change of distance. **Velocity**: rate of change of displacement.
- **Acceleration**: rate of change of velocity.

![What a velocity–time graph tells you](figure-velocity-time)

## Reading graphs

| Graph | Gradient | Area under it |
|---|---|---|
| displacement–time | velocity | – |
| velocity–time | acceleration | displacement |
| acceleration–time | – | change in velocity |

- For a curve, draw a **tangent** and use a large triangle to find the gradient.
- Area below the time axis is displacement in the opposite direction. Add all areas as positive to get distance.

## Worked example
*A car speeds up steadily from rest to 20 m s⁻¹ in 8.0 s, then keeps that speed for 10 s. How far does it go?* The area is a triangle and a rectangle: ½ × 8.0 × 20 + 10 × 20 = 80 + 200 = **280 m**.

## Common mistakes
- Saying that a falling velocity–time line means "moving back". It moves back only when the velocity is below zero.
- Using velocity ÷ time for a curved graph instead of a tangent.

# 2 | 6-7 | Equations of motion
## The four equations
They work only for **constant acceleration in a straight line**.

| Equation | Missing quantity |
|---|---|
| v = u + at | s |
| s = ½(u + v)t | a |
| s = ut + ½at² | v |
| v² = u² + 2as | t |

## Where they come from
- Acceleration is (v − u)/t, so v = u + at.
- With constant acceleration the average velocity is ½(u + v), so s = ½(u + v)t.
- Put v = u + at into the second: s = ½(2u + at)t = ut + ½at².
- From the first, t = (v − u)/a. Put it into the second: s = (v + u)(v − u)/2a, so v² = u² + 2as.

## How to solve
1. Choose which direction is positive.
2. Write u, v, a, s, t and fill in the three you know.
3. Take the equation without the quantity you neither know nor need.

## Worked example
*A train slows from 30 m s⁻¹ to 10 m s⁻¹ over 400 m. Find its acceleration.* v² = u² + 2as gives 100 = 900 + 800a, so a = **−1.0 m s⁻²**. The minus sign shows that it slows down.

## Common mistakes
- Using these equations when the acceleration changes, for example with air resistance.
- Forgetting a minus sign when something slows down.
- Using one equation for two stages with different accelerations. Work on each stage alone.

# 2 | 8 | Free fall
## What to know
Without air resistance every object falls with the same acceleration, **g = 9.81 m s⁻²**, whatever its mass. Taking up as positive, a = −9.81 m s⁻² the whole time: on the way up, at the top and on the way down.

At the highest point the **velocity is zero, but the acceleration is still 9.81 m s⁻² downwards**.

![A ball thrown up that bounces once (up is positive)](figure-free-fall)

## Experiment to measure g
1. Hold a steel ball with an electromagnet. Switching the magnet off starts a timer.
2. The ball falls a measured height h and opens a trapdoor or passes a light gate, which stops the timer.
3. Repeat for several heights and take the mean time for each.
4. From h = ½gt², plot h against t². The gradient is ½g, so **g = 2 × gradient**.

A small heavy ball keeps air resistance small. A delay before the ball leaves the magnet gives a systematic error.

## Worked example
*A stone is thrown up at 12 m s⁻¹. How high does it go?* v² = u² + 2as: 0 = 144 − 2 × 9.81 × s, so s = **7.3 m**.

## Bouncing ball
On a velocity–time graph a bouncing ball gives parallel straight lines with gradient −9.81, and a sudden jump at each bounce.

## Common mistakes
- Saying that acceleration is zero at the top.
- Changing the sign of g halfway through the motion.

# 2 | 9 | Projectiles
## The idea
The horizontal and vertical motions are **independent**. Only the time is shared.
- Horizontal: no force, so the velocity is constant: x = u cos θ × t.
- Vertical: acceleration g downwards, so use the equations of motion with u sin θ.

The path is a parabola when air resistance is ignored.

![The two parts of the velocity along the path](figure-projectile)

## How to solve
1. Split the starting velocity into two components.
2. Find the **time** from one direction, usually the vertical.
3. Use that time in the other direction.

## Worked example
*A ball rolls off a table 0.80 m high at 2.0 m s⁻¹. Where does it land?*
- Vertical: 0.80 = ½ × 9.81 × t², so t = 0.404 s.
- Horizontal: x = 2.0 × 0.404 = **0.81 m** from the table.

The speed on landing combines both components: v(vertical) = 9.81 × 0.404 = 3.96 m s⁻¹, so the speed is √(2.0² + 3.96²) = 4.4 m s⁻¹.

## Common mistakes
- Putting the full starting speed into the vertical equation.
- Saying that the velocity at the top is zero. Only the vertical part is zero.
- With air resistance the range and the height are both smaller, and the path is steeper on the way down.

# 3 | 10 | Mass, weight and Newton’s laws
## Words to get right
- **Mass** is the property of an object that resists a change in its motion.
- **Weight** is the force of a gravitational field on a mass: W = mg.

## Newton's laws
1. An object stays at rest or moves with constant velocity **unless a resultant force acts on it**.
2. The resultant force is equal to the **rate of change of momentum**, and acts in the direction of that change. For constant mass it becomes F = ma.
3. When object A exerts a force on object B, then B exerts a force on A that is **equal in size, opposite in direction and of the same type**.

The two forces of the third law act on **different objects**, so they never cancel each other. The weight of a book and the push of the table on it are *not* such a pair: both act on the book.

## Worked example
*A 60 kg person stands in a lift that accelerates upwards at 1.5 m s⁻². Find the push of the floor.* R − mg = ma, so R = 60 × (9.81 + 1.5) = **680 N**.

*Two blocks of 2.0 kg and 3.0 kg are pulled along a smooth floor by 20 N.* Together a = 20/5.0 = 4.0 m s⁻². The string between them pulls only the block behind it: with the 2.0 kg block behind, T = 2.0 × 4.0 = **8.0 N**.

## Common mistakes
- Using one force in F = ma instead of the **resultant** force.
- Thinking that a moving object needs a force to keep moving. Constant velocity means zero resultant force.

# 3 | 11 | Drag and terminal velocity
## What to know
- Friction and drag act **against** the motion.
- Drag in air or a liquid **increases with speed**.

![How the velocity grows when something falls through air](figure-terminal)

## A falling object, step by step
1. At the start the speed is zero, so there is no drag. The acceleration is g.
2. As the speed goes up, drag goes up. The resultant force (weight − drag) gets smaller, so the **acceleration gets smaller**. The object still speeds up.
3. When drag equals weight, the resultant force is zero. The speed is constant: this is the **terminal velocity**.

On a velocity–time graph the line starts with gradient 9.81, bends over and becomes flat.

## Opening a parachute
Drag jumps above the weight, so the resultant force is upwards. The person slows down but still moves **down**. As the speed falls, drag falls, until it equals the weight again at a lower terminal velocity.

## Going up with air resistance
On the way up, drag and weight both act downwards, so the deceleration is larger than g. On the way down they act in opposite directions, so the acceleration is smaller than g. So the way down takes longer.

In a liquid, remember the upthrust too: weight = drag + upthrust at terminal velocity.

## Common mistakes
- "The drag becomes larger than the weight" during a normal fall. It only becomes equal.
- Saying that the speed decreases, when only the acceleration decreases.

# 3 | 12-15 | Momentum, impulse and collisions
## What to know
- **Momentum** p = mv, in kg m s⁻¹ or N s. It is a vector, so its sign matters.
- **Force** is the rate of change of momentum: F = Δp/Δt.
- **Principle of conservation of momentum**: the total momentum of a system stays constant when no external resultant force acts on it.

![After the collision the sideways momenta are equal and opposite](figure-collision-2d)

## Elastic and inelastic

| | Momentum | Total kinetic energy |
|---|---|---|
| Elastic | conserved | conserved |
| Inelastic | conserved | some changes into other forms |

In an **elastic** collision the relative speed of approach equals the relative speed of separation. This is often faster than working with kinetic energy.

## Worked example: one dimension
*A 2.0 kg trolley at 3.0 m s⁻¹ hits a 1.0 kg trolley at rest, and they stick.* 2.0 × 3.0 = 3.0 × v, so v = **2.0 m s⁻¹**. Kinetic energy before is 9.0 J and after is 6.0 J, so the collision is inelastic.

## Worked example: force of a rebound
*A 0.060 kg ball hits a wall at 20 m s⁻¹ and comes back at 15 m s⁻¹. Contact lasts 5.0 ms.* Δp = 0.060 × (−15 − 20) = −2.1 N s. The size of the force is 2.1 ÷ 0.0050 = **420 N**. The velocities are **added**, because the direction changes.

## Force with a flow
When mass arrives at a steady rate, F = v × (mass per second). Water of 3.0 kg s⁻¹ that hits a wall at 8.0 m s⁻¹ and does not bounce pushes with 24 N.

On a force–time graph, the area is the change in momentum.

## Two dimensions
Momentum is conserved **in each direction separately**. Write one equation along the first motion and one at right angles to it. If nothing moved sideways before, the sideways momenta afterwards are equal and opposite.

## Explosions
The total momentum stays what it was before, often zero: m₁v₁ = m₂v₂. The lighter part is faster and has **more** kinetic energy, because E = p²/2m.

## Common mistakes
- Leaving out the minus sign for an object that moves the other way.
- Saying that momentum is lost in an inelastic collision. Only kinetic energy is.
- Saying that the momentum of a ball is conserved when it hits a wall. The wall (and the Earth) takes part too.

# 4 | 16-17 | Moments and couples
## Definitions
- **Centre of gravity**: the single point at which the whole weight of an object may be taken to act.
- **Moment of a force**: force × **perpendicular** distance from the pivot to the line of the force. Unit N m.
- **Couple**: two equal forces in opposite directions whose lines do not meet. It makes an object turn only, with no resultant force.
- **Torque of a couple**: **one** of the forces × the perpendicular distance **between** them.

![The distance is always at right angles to the force](figure-moment)

## Forces at an angle
If a force F acts at distance L along a beam, and at angle θ to the beam, its moment is F × L sin θ. You can also split F into components: the part along the beam has no moment.

## Worked example
*A uniform 2.0 m beam weighing 50 N is hinged to a wall. A cable at its end makes 30° with the beam. Find the tension.* Take moments about the hinge: T sin 30° × 2.0 = 50 × 1.0, so T = **50 N**.

*A wheel nut needs 90 N m. Two hands push in opposite directions, 0.45 m apart.* Each force is 90 ÷ 0.45 = **200 N**.

## Common mistakes
- Using the distance along the object instead of the perpendicular distance.
- Using both forces for a couple, which doubles the answer.
- Forgetting the weight of a uniform beam, which acts at its middle.

# 4 | 18 | Equilibrium and density
## Two conditions
An object is in **equilibrium** when
1. there is no resultant force, and
2. there is no resultant torque (about any point).

**Principle of moments**: for an object in equilibrium, the sum of the clockwise moments about any point equals the sum of the anticlockwise moments about the same point.

Choose a pivot where an unknown force acts. That force then has no moment.

![Three forces in equilibrium make a closed triangle](figure-triangle)

## Three forces
Three forces in equilibrium make a **closed triangle** when drawn tip to tail. All three arrows go round the same way. Solve it by scale drawing, by trigonometry, or by components.

Their lines of action also pass through one point, if they are not parallel.

## Worked example
*A 12 N picture hangs from two strings, each at 40° to the horizontal.* Vertically: 2T sin 40° = 12, so T = **9.3 N**.

## Density
ρ = m/V, in kg m⁻³. To change g cm⁻³ into kg m⁻³, multiply by 1000. For a mixture, add the masses and add the volumes, then divide. Do not average the densities.

## Common mistakes
- Checking only the forces. Two equal and opposite forces can still turn an object.
- Drawing the triangle with an arrow pointing the wrong way.

# 4 | 19-20 | Pressure in fluids and upthrust
## Pressure
**Pressure** is force per unit area, with the force at right angles to the area: p = F/A. 1 Pa = 1 N m⁻².

![Why there is an upthrust: the pressure below is larger](figure-upthrust)

## Pressure in a liquid: where it comes from
Take a column of liquid with area A and height Δh.
- Volume = AΔh, so mass = ρAΔh and weight = ρAΔh g.
- Pressure = weight ÷ A, so **Δp = ρgΔh**.

The area cancels: only the depth, the density and g matter. Total pressure at a depth is atmospheric pressure + ρgΔh.

## Upthrust
The bottom of an object is deeper than its top, so the pressure there is larger. The upward force on the bottom is larger than the downward force on the top. This **difference** is the upthrust.

**Archimedes**: upthrust = weight of the fluid pushed away, **F = ρgV**. ρ is the density of the **fluid**, and V is the volume **under the surface**.

An object floats when upthrust = weight.

## Worked example
*A 0.020 m³ block of density 2500 kg m⁻³ hangs on a rope in water.* Weight = 2500 × 9.81 × 0.020 = 490 N. Upthrust = 1000 × 9.81 × 0.020 = 196 N. Tension = 490 − 196 = **294 N**.

*What part of an iceberg (920 kg m⁻³) is under sea water (1030 kg m⁻³)?* 920/1030 = **89%**.

## Common mistakes
- Using the density of the object for the upthrust.
- Thinking that upthrust grows with depth. Once the object is completely under water it stays the same.
- Forgetting to add atmospheric pressure when the question asks for the total pressure.

# 5 | 21 | Work and conservation of energy
## Definitions
- **Work done** = force × displacement **in the direction of the force**. W = Fs cos θ. Unit: joule.
- **Conservation of energy**: energy cannot be created or destroyed. It can only change from one form to another.

No work is done by a force at right angles to the motion, such as the push of the floor on a sliding box.

## Using energy
Write one line for the whole journey: energy at the start = energy at the end + work done against friction.

## Work done by a gas
When a gas expands by ΔV at constant pressure p, it does work W = pΔV.

## Worked example
*A 20 kg box is pulled 5.0 m up a slope that rises 3.0 m. Friction is 30 N.* Gain in potential energy: 20 × 9.81 × 3.0 = 589 J. Work against friction: 30 × 5.0 = 150 J. Total work = **740 J**.

## Common mistakes
- Using the length of the slope in mgΔh. Use the height.
- Leaving out the angle when a rope pulls at an angle.

# 5 | 22-23 | Kinetic and potential energy
## The two formulas
- Gravitational potential energy near the Earth: **ΔE = mgΔh**
- Kinetic energy: **E = ½mv²**

## Where they come from
**Potential energy.** To lift a mass at constant speed the force is mg. Work = force × distance = mg × Δh. This work is the gain in potential energy.

**Kinetic energy.** A constant resultant force F moves a mass from rest through s. From v² = 0 + 2as, as = ½v². Work = Fs = mas = **½mv²**.

## Using them
For a fall without friction: mgΔh = ½mv², so v = √(2gΔh). The mass cancels, and the shape of the path does not matter.

With friction, the missing energy is the work done against friction: Fd.

## Useful facts
- Twice the speed means **four** times the kinetic energy.
- E = p²/2m links kinetic energy and momentum.
- At the top of a projectile's path the kinetic energy is not zero. It is ½m(u cos θ)².

## Worked example
*A 0.50 kg ball falls 2.0 m and rebounds to 1.5 m. How much energy is lost in the bounce?* 0.50 × 9.81 × (2.0 − 1.5) = **2.5 J**.

## Common mistakes
- Working out ½m(v − u)² for a change. Use ½mv² − ½mu².
- Plotting kinetic energy against time as a straight line for a falling object. Against **distance** it is straight; against time it is a curve, because v² grows with t².

# 5 | 24 | Power and efficiency
## Definitions
- **Power** is work done per unit time: P = W/t. 1 W = 1 J s⁻¹.
- **Efficiency** = useful energy output ÷ total energy input. The same works with power. Multiply by 100 for a percentage. It is never above 100%.

## P = Fv
Work is Fs, so P = Fs/t. And s/t is the velocity, so **P = Fv**. F is the force of the engine, and v the velocity in its direction.

At the **top speed** the engine's force equals the total resistance. So the resistance is P/v.

## Worked example
*A 1200 kg car climbs a slope at 15 m s⁻¹, rising 1 m for every 20 m along the road. Resistance is 400 N. Find the useful power.* Force down the slope from weight: 1200 × 9.81 ÷ 20 = 589 N. Total force 989 N. P = 989 × 15 = **15 kW**.

*A pump lifts 30 kg of water each second through 8.0 m and uses 3.2 kW.* Useful power: 30 × 9.81 × 8.0 = 2350 W. Efficiency = 2350/3200 = **74%**.

## Common mistakes
- Using the resultant force in P = Fv when the question asks for the engine's power.
- Turning the efficiency fraction upside down. Input is always the larger number.

# 6 | 25 | Springs and Hooke’s law
## Words to get right
- **Load**: the force on the material. **Extension**: increase in length. **Compression**: decrease in length.
- **Hooke's law**: the extension is proportional to the load, up to the **limit of proportionality**.
- **Spring constant** k = F/x, in N m⁻¹. A large k means a stiff spring.

Extension is the new length minus the **original** length, never the whole length.

![Two equal springs in series and in parallel](figure-springs)

## Springs together

| Arrangement | Each spring carries | Total k |
|---|---|---|
| Two equal springs in series (end to end) | the full load | k/2 |
| Two equal springs in parallel (side by side) | half of the load | 2k |

## Worked example
*A spring is 12.0 cm long. With 6.0 N it is 15.0 cm long.* x = 0.030 m, so k = 6.0/0.030 = **200 N m⁻¹**. Two of these in parallel under 6.0 N extend by 1.5 cm.

## Common mistakes
- Leaving the extension in cm.
- Mixing up the rules for series and parallel with the ones for resistors. For springs they are the other way round.

# 6 | 26-27 | Stress, strain and the Young modulus
## Definitions
- **Stress** = force ÷ cross-sectional area. σ = F/A, unit Pa.
- **Strain** = extension ÷ original length. ε = x/L, no unit.
- **Young modulus** = stress ÷ strain. E = FL/(Ax), unit Pa.

The Young modulus belongs to the **material**. The spring constant belongs to one piece of it: k = EA/L. A longer wire is easier to stretch and a thicker wire is harder to stretch, but the Young modulus is the same.

![Measuring the Young modulus of a wire](figure-wire)

## Experiment for a wire
1. Clamp a long thin wire. Let it run over a pulley, and put a marker on it beside a scale.
2. Measure the original length L from the clamp to the marker with a metre rule.
3. Measure the diameter with a **micrometer** at several places and in two directions. Take the mean, and A = πd²/4.
4. Add loads one by one and read the extension each time. Take the loads off to check that the wire goes back.
5. Plot force against extension. In the straight part, E = gradient × L/A.

A **long, thin** wire gives a larger extension, so its percentage uncertainty is smaller. Wear safety glasses.

## Worked example
*A 2.0 m steel wire, diameter 0.40 mm, carries 50 N. E = 2.0 × 10¹¹ Pa.* A = π × (0.40 × 10⁻³)²/4 = 1.26 × 10⁻⁷ m². x = FL/(AE) = 100 ÷ (1.26 × 10⁻⁷ × 2.0 × 10¹¹) = **4.0 mm**.

## Common mistakes
- Using the diameter as the radius.
- Writing mm² as 10⁻³ m². It is 10⁻⁶ m².
- If the diameter doubles, the area becomes **four** times as large, so the extension is a quarter.

# 6 | 28-29 | Elastic and plastic behaviour
## Words to get right
- **Elastic deformation**: the object goes back to its original shape when the load is removed.
- **Plastic deformation**: the object stays deformed when the load is removed.
- **Elastic limit**: the largest load (or stress) for which the deformation is still elastic.

The limit of proportionality is where the straight line ends. The elastic limit is usually a little after it.

![A wire stretched past its elastic limit, and the load taken off again](figure-stretching)

## Energy
The **area under a force–extension graph is the work done**. In the straight part this is stored as elastic potential energy:

**E = ½Fx = ½kx²**

Twice the extension means four times the energy. For a curve, count squares or split the area into simple shapes.

When a wire was stretched past its elastic limit, the unloading line is parallel to the first straight part but does not go back to zero. The area **between** the two lines is energy turned into heat.

## Worked example
*A spring with k = 400 N m⁻¹ is pressed 5.0 cm and fires a 0.020 kg ball.* E = ½ × 400 × 0.050² = 0.50 J. If all of it becomes kinetic energy, v = √(2 × 0.50/0.020) = **7.1 m s⁻¹**.

## Stress–strain graph
Its gradient in the straight part is the Young modulus. The area under it is energy per unit **volume**.

## Common mistakes
- Using E = Fx without the ½.
- Using ½kx² after the limit of proportionality. There only the area works.
- If a spring goes from extension x₁ to x₂, the work is ½k(x₂² − x₁²), not ½k(x₂ − x₁)².

# 7 | 30-31 | Wave basics
## Words to get right
- **Displacement**: distance of a point from its rest position, in a given direction.
- **Amplitude**: the largest displacement.
- **Wavelength λ**: the smallest distance between two points that move in phase.
- **Period T**: time for one complete oscillation. **Frequency f**: number of oscillations per unit time. f = 1/T.
- **Phase difference**: how far one oscillation is ahead of another, in degrees or radians. One full cycle is 360° or 2π rad.
- A **progressive wave** transfers energy without transferring the material.

![The same wave on two different graphs](figure-two-graphs)

## Wave equation
In one period T the wave moves one wavelength. So speed = λ/T, and since f = 1/T, **v = fλ**.

When a wave enters another material its frequency stays the same. Its speed and wavelength change.

## Two graphs that look the same
- **Displacement–distance**: a photo of the whole wave. One repeat is the **wavelength**.
- **Displacement–time**: one point. One repeat is the **period**.

## Phase difference
Two points a distance x apart: phase difference = (x/λ) × 360°. With a time difference t: (t/T) × 360°.

## Worked example
*A wave of frequency 250 Hz travels at 340 m s⁻¹. Two points are 0.34 m apart.* λ = 340/250 = 1.36 m. Phase difference = 0.34/1.36 × 360° = **90°**.

## Which way does a point move next?
Draw the wave a little later, moved in its direction of travel. Compare the height of the new line at that point.

## Common mistakes
- Measuring amplitude from top to bottom. It is from the middle to the top.
- Reading the wavelength from a time graph.

# 7 | 32 | Transverse and longitudinal waves, and the CRO
## Two types

| | Transverse | Longitudinal |
|---|---|---|
| Particles vibrate | at right angles to the direction of energy transfer | parallel to it |
| You see | crests and troughs | compressions and rarefactions |
| Examples | light, all electromagnetic waves, waves on a string | sound |
| Can be polarised | yes | no |

A displacement–distance graph can be drawn for both. In a longitudinal wave, the centres of compressions and rarefactions are where the **displacement is zero**.

![A sound wave: the particles move along the direction of the energy](figure-longitudinal)

## Cathode-ray oscilloscope
- **Time-base**: time for each division across. Period = divisions for one cycle × time-base. Then f = 1/T.
- **y-gain**: volts for each division up. Amplitude = divisions from the middle to the top × y-gain.

## Worked example
*One cycle covers 4.0 divisions and the time-base is 0.50 ms per division. The trace is 6.0 divisions from top to bottom, with 2.0 V per division.* T = 2.0 ms, so f = **500 Hz**. Amplitude = 3.0 × 2.0 = **6.0 V**.

## Common mistakes
- Counting divisions for two cycles and forgetting to divide by two.
- Using the whole height of the trace as the amplitude.
- Leaving the time-base in ms or μs.

# 7 | 33 | Intensity
## What to know
- **Intensity** is power per unit area, at right angles to the direction of the wave: I = P/A, unit W m⁻².
- **Intensity is proportional to amplitude²**: I ∝ A².

Twice the amplitude gives four times the intensity. Half the intensity means the amplitude is divided by √2.

## Spreading out from a point
Energy from a small source spreads over a sphere with area 4πr². So I = P/(4πr²): intensity is proportional to **1/r²**, and amplitude is proportional to **1/r**.

## Worked example
*At 2.0 m from a small loudspeaker the intensity is 8.0 × 10⁻³ W m⁻². Find it at 4.0 m.* The distance is twice as large, so the intensity is a quarter: **2.0 × 10⁻³ W m⁻²**. The amplitude is half.

## Working with ratios
Write I₂/I₁ = (A₂/A₁)². Put in the ratio you know, and take the square or the square root.

## Common mistakes
- Forgetting to take the square root when going from intensity to amplitude.
- Using the radius of a detector when the question gives its diameter.

# 7 | 34 | Doppler effect
## What to know
When a source of sound moves relative to an observer who stands still, the **observed frequency is different** from the frequency of the source.
- Source comes closer: the waves are pressed together, so the wavelength is shorter and the frequency **higher**.
- Source moves away: the wavelength is longer and the frequency **lower**.

![The source moves to the right](figure-doppler)

## Formula
**f₀ = fₛ v / (v ± vₛ)**

v is the speed of sound, vₛ the speed of the source. Use **minus** when the source comes closer and **plus** when it moves away. Then check: closer must give a higher frequency.

## Worked example
*A horn of 500 Hz moves at 30 m s⁻¹. The speed of sound is 340 m s⁻¹.*
- Coming closer: 500 × 340/310 = **548 Hz**
- Going away: 500 × 340/370 = **459 Hz**

## Passing by
At a constant speed, the frequency is steadily high while the source comes straight towards you, drops as it passes, and then is steadily low. It does not rise slowly as the source comes closer. Only the **loudness** does that.

For a source on a circle, the highest frequency is heard when it moves directly towards you, and the lowest when it moves directly away.

## Common mistakes
- Choosing the wrong sign. Always do the check.
- Saying that the speed of sound changes. Only the wavelength and the observed frequency do.

# 7 | 35 | Electromagnetic spectrum
## What to know
All electromagnetic waves are **transverse** and travel at the same speed in free space: **c = 3.00 × 10⁸ m s⁻¹**. They need no material.

## Regions

| Region | Typical wavelength |
|---|---|
| Radio | longer than 0.1 m |
| Microwave | 10⁻³ to 10⁻¹ m |
| Infrared | 7 × 10⁻⁷ to 10⁻³ m |
| Visible | 4 × 10⁻⁷ (violet) to 7 × 10⁻⁷ m (red) |
| Ultraviolet | 10⁻⁸ to 4 × 10⁻⁷ m |
| X-rays | 10⁻¹³ to 10⁻⁸ m |
| γ-rays | 10⁻¹⁶ to 10⁻¹⁰ m |

The ranges of X-rays and γ-rays overlap. The difference is where they come from: γ-rays come from the nucleus.

From radio to γ-rays the wavelength gets shorter and the frequency higher.

## Worked example
*An electromagnetic wave has frequency 1.2 × 10¹⁰ Hz. Which region?* λ = c/f = 3.00 × 10⁸ ÷ 1.2 × 10¹⁰ = 0.025 m, so **microwave**.

## Common mistakes
- Thinking that sound belongs here. It is longitudinal and needs a material.
- Mixing up nm (10⁻⁹ m) and μm (10⁻⁶ m). Visible light is 400 to 700 nm.

# 7 | 36 | Polarisation
## What to know
- In an unpolarised wave the vibrations are in many directions at right angles to the direction of travel.
- In a **plane-polarised** wave they are in **one** plane only, which contains the direction of travel.
- Only **transverse** waves can be polarised. So polarisation is the proof that light is transverse, and sound cannot be polarised.

![The middle filter lets some light through to the last one](figure-malus)

## Malus's law
Polarised light of intensity I₀ meets a filter at angle θ to its plane of vibration:

**I = I₀ cos² θ**

The filter lets through the component A₀ cos θ of the amplitude. Intensity goes with amplitude squared, which gives cos².

| θ | 0° | 30° | 45° | 60° | 90° |
|---|---|---|---|---|---|
| I/I₀ | 1 | 0.75 | 0.50 | 0.25 | 0 |

After each filter the light is polarised **along that filter**. So the next angle is measured from the last filter.

## Worked example
*Polarised light meets a filter at 30°, then a second filter at 90° to the original plane.* After the first: 0.75 I₀. The second is at 60° to the first: 0.75 × 0.25 = **0.19 I₀**. Without the first filter nothing would get through.

## Common mistakes
- Measuring every angle from the original plane.
- Using cos θ for intensity. That is for the amplitude.

# 8 | 37 | Superposition and stationary waves
## Principle of superposition
When two or more waves **meet at a point**, the resultant displacement is the **sum of the displacements** of the waves. Displacements have signs.

![The longest waves that fit on a string and in a closed pipe](figure-stationary)

## How a stationary wave forms
Two progressive waves of the **same type, frequency, speed and similar amplitude** travel in **opposite directions** and overlap. Often one is the reflection of the other.
- **Node**: amplitude is always zero.
- **Antinode**: amplitude is largest.
- Distance from node to next node = **λ/2**. From node to next antinode = **λ/4**.

## Compared with a progressive wave

| | Stationary | Progressive |
|---|---|---|
| Energy | stored, not carried along | carried along |
| Amplitude | changes from zero to a maximum | the same everywhere |
| Phase | all points between two nodes in phase; in neighbouring loops opposite (180°) | changes along the wave |

## Patterns

| | Longest wave | Next ones |
|---|---|---|
| String fixed at both ends, length L | λ = 2L | 2L/2, 2L/3, 2L/4 … |
| Pipe open at both ends | λ = 2L | the same |
| Pipe closed at one end | λ = 4L | 4L/3, 4L/5 … (odd numbers only) |

A closed end is a node and an open end is an antinode.

## Experiments
- **String**: a vibrator at one end, a pulley with masses at the other. Change the frequency until clear loops appear.
- **Microwaves**: transmitter, metal plate that reflects, and a small detector moved between them. Measure across many nodes and divide.
- **Air column**: a tuning fork over a tube in water. Loud when the length is λ/4, 3λ/4 and so on. The difference between two neighbouring loud lengths is λ/2.

## Worked example
*The detector moves 14 cm from the first to the eleventh node.* That is 10 half wavelengths: λ/2 = 1.4 cm, so λ = **2.8 cm**.

## Common mistakes
- Counting nodes instead of the gaps between them.
- Using λ for the distance between two nodes.

# 8 | 38-39 | Diffraction and two-source interference
## Diffraction
**Diffraction** is the spreading of a wave when it passes through a gap or around an edge. The wavelength does not change. It is greatest when the gap is **about the same size as the wavelength**. With a gap much wider than the wavelength, only the edges bend.

Sound (λ about 1 m) spreads through a door. Light does not.

![The double slit (not to scale)](figure-double-slit)

## Interference
- **Interference**: two or more waves overlap, and the resultant displacement is the sum of their displacements.
- **Coherent** sources have a **constant phase difference**. So they have the same frequency.

For sources in phase:

| | Path difference | Phase difference |
|---|---|---|
| Constructive (bright, loud) | nλ | 0°, 360° … |
| Destructive (dark, quiet) | (n + ½)λ | 180°, 540° … |

## To see clear fringes
1. The sources are coherent.
2. The waves are of the same type and overlap.
3. The amplitudes are about equal, so that the dark fringes are really dark.
4. If the waves are polarised, they vibrate in the same plane.

## Double slit
**λ = ax/D**: a is the distance between the slits (centre to centre), x the distance between neighbouring bright fringes, D the distance from slits to screen.

Measure across many fringes and divide. Fringes are wider with a longer wavelength, a larger D or a smaller a.

## Worked example
*Slits 0.50 mm apart, screen 1.8 m away, ten fringe spacings cover 21 mm.* x = 2.1 mm. λ = 0.50 × 10⁻³ × 2.1 × 10⁻³ ÷ 1.8 = **5.8 × 10⁻⁷ m**.

## What changes?
- One slit made narrower or darker: the spacing stays. Bright fringes get darker and dark fringes are no longer completely dark.
- White light: white in the middle, coloured fringes at the sides with violet nearest the middle.

## Common mistakes
- "Coherent means in phase." It means a **constant** phase difference.
- Using fringe width from ten fringes as if there were ten gaps. Ten bright fringes have nine gaps.

# 8 | 40 | Diffraction grating
## What to know
A grating has very many equal slits close together. Its bright lines are sharp and bright, and far apart.

**d sin θ = nλ**
- d: distance between neighbouring slits. With N lines per metre, **d = 1/N**.
- θ: angle from the straight-through direction.
- n: order (0, 1, 2 …). n = 0 is straight ahead.

![Bright lines of a grating, the same on both sides](figure-grating)

## Highest order
sin θ cannot be more than 1. So n is at most d/λ. Round **down**. The total number of bright lines is 2n + 1.

## Worked example
*600 lines per mm, λ = 500 nm.* d = 1 × 10⁻³/600 = 1.67 × 10⁻⁶ m. d/λ = 3.3, so the highest order is 3, with **7 bright lines** in all. First order: sin θ = 0.30, so θ = **17.5°**.

## Measuring a wavelength
1. Send light from a laser straight at the grating, with a screen at distance D.
2. Measure from the centre to a bright line of order n: distance y. Then tan θ = y/D.
3. Work out λ = d sin θ/n.

Measure between the two lines of the same order and halve it. A higher order gives a larger angle and a smaller percentage uncertainty.

## With white light
The centre is white. Every other order is a spectrum with **violet nearest the centre** and red furthest.

## Common mistakes
- Using the number of lines as d.
- Using the angle between the two first orders as θ. It is 2θ.
- Forgetting that lines per mm must become lines per metre.

# 9 | 41 | Charge and drift velocity
## What to know
- **Electric current** is a flow of charge carriers. In metals these are free electrons. They move from − to +, opposite to the conventional current.
- Charge is **quantised**: it comes only in multiples of e = 1.60 × 10⁻¹⁹ C.
- **Q = It**. One coulomb is the charge that passes in one second when the current is one ampere.

## Drift velocity
**I = Anvq**
- A: cross-sectional area
- n: **number density**, the number of charge carriers per unit volume (m⁻³)
- v: mean drift velocity
- q: charge of each carrier

**Why it is true.** In time t the carriers move vt. All those in the volume Avt pass the end: nAvt carriers, with charge nAvtq. Divide by t.

## What changes v
In one wire with two thicknesses, the current is the same. So where the wire is thinner, electrons drift **faster**. Half the diameter means a quarter of the area and four times the velocity.

Semiconductors have a much smaller n than metals, so their carriers drift faster for the same current and area.

## Worked example
*A copper wire (n = 8.5 × 10²⁸ m⁻³) of area 1.0 × 10⁻⁶ m² carries 2.0 A.* v = 2.0 ÷ (1.0 × 10⁻⁶ × 8.5 × 10²⁸ × 1.60 × 10⁻¹⁹) = **1.5 × 10⁻⁴ m s⁻¹**. That is less than a millimetre each second.

## Common mistakes
- Leaving the time in minutes.
- Using n as the total number of electrons instead of the number per m³.
- An α-particle or a double ion carries 2e, not e.

# 9 | 42 | Current, p.d., resistance and power
## Definitions
- **Potential difference**: energy transferred **per unit charge** from electrical to other forms. V = W/Q. 1 V = 1 J C⁻¹.
- **Resistance**: potential difference ÷ current. R = V/I. 1 Ω = 1 V A⁻¹.

## Power
P = VI. With V = IR this becomes P = I²R and P = V²/R.

Which one to use?
- Parts in **series** have the same current: compare with P = I²R. The larger resistance takes more power.
- Parts in **parallel** have the same p.d.: compare with P = V²/R. The smaller resistance takes more power.

Energy: W = VIt = Pt.

## Worked example
*A 12 V, 36 W lamp.* I = 36/12 = 3.0 A, R = 12/3.0 = **4.0 Ω**. In 5.0 minutes the charge is 3.0 × 300 = 900 C and the energy is 900 × 12 = **11 kJ**.

*The p.d. across a fixed resistor falls to half.* P = V²/R, so the power falls to a **quarter**.

## Common mistakes
- Defining p.d. as "energy of the charge". Say energy **per unit charge**.
- Defining resistance as the gradient of a V–I graph. It is the ratio V/I at a point.
- Using the supply voltage for one part of a circuit.

# 9 | 43 | I–V characteristics
## Ohm's law
The current through a metallic conductor is **proportional to the p.d.** across it, provided that the **temperature stays constant** (and other physical conditions too).

![Three I–V graphs to know by heart](figure-characteristics)

## Three graphs (I up, V across)

| Component | Shape | Why |
|---|---|---|
| Metal at constant temperature | straight line through zero | R is constant |
| Filament lamp | S-curve that gets **less steep** | larger current, hotter filament, larger R |
| Semiconductor diode | about zero until 0.6 V, then steep. Backwards: about zero | very large R backwards; small R forwards above about 0.6 V |

## Filament lamp, in words
As the current goes up the temperature goes up. The ions of the metal vibrate more, so electrons collide with them more often. The resistance rises.

## Resistance from a graph
Read V and I at the point and divide: R = V/I. **Do not use the gradient of a curve.** On an I–V graph, a steeper line from zero to the point means a smaller resistance.

## Worked example
*A lamp passes 0.20 A at 2.0 V and 0.40 A at 6.0 V.* R goes from 10 Ω to **15 Ω**, because the filament is hotter.

## Common mistakes
- Saying that a lamp obeys Ohm's law because its p.d. rises with the current.
- Not looking which quantity is on which axis.

# 9 | 44 | Resistivity, LDRs and thermistors
## Resistivity
**R = ρL/A**

ρ (rho) is the resistivity, in Ω m. It belongs to the material, at a given temperature. R belongs to one piece of it.
- Twice the length: twice the resistance.
- Twice the **diameter**: four times the area, so a quarter of the resistance.

If a wire is stretched to twice its length, its volume stays the same. So the area is half and the resistance becomes **four** times as large.

## Worked example
*A 1.5 m wire of diameter 0.30 mm has resistance 10 Ω.* A = π × (0.30 × 10⁻³)²/4 = 7.07 × 10⁻⁸ m². ρ = RA/L = 10 × 7.07 × 10⁻⁸ ÷ 1.5 = **4.7 × 10⁻⁷ Ω m**.

## Sensors
- **LDR**: more light, **less** resistance.
- **Thermistor** (negative temperature coefficient): hotter, **less** resistance.

Both curves fall steeply at first and then less and less.

## Measuring resistivity
Measure R for several lengths, and plot R against L. The gradient is ρ/A. Find A from the diameter, measured with a micrometer at several places. Keep the current small so that the wire stays cool.

## Common mistakes
- Writing the unit as Ω/m or Ω m⁻¹. It is Ω m (ohm metre).
- Using the radius when the question gives the diameter.

# 10 | 45-47 | E.m.f. and internal resistance
## Definitions
- **E.m.f.**: energy transferred **per unit charge** by a source in driving charge around a **complete circuit**.
- **Potential difference**: energy transferred per unit charge from electrical to other forms in a component.

E.m.f. is about energy going **into** the circuit; p.d. is about energy coming **out**. Both are measured in volts.

![A battery with internal resistance r, and its graph](figure-battery)

## Internal resistance
A real cell has resistance r inside it. When a current flows, some energy is turned into heat inside the cell:

**E = V + Ir**, or **E = I(R + r)**

V is the **terminal p.d.** and Ir are the "lost volts".
- No current (open switch): V = E. So a voltmeter with a very large resistance reads the e.m.f.
- More current: more lost volts, so a **smaller** terminal p.d.

## Finding E and r
Change a variable resistor and measure V and I. Since V = E − Ir, a graph of V against I is a straight line:
- it meets the V axis at **E**
- its gradient is **−r**

## Worked example
*A cell gives 1.40 V with 0.20 A and 1.25 V with 0.50 A.* The p.d. falls by 0.15 V for 0.30 A more, so r = **0.50 Ω**. E = 1.40 + 0.20 × 0.50 = **1.50 V**.

## Power
- Total power from the cell: EI
- To the outside: VI
- Lost inside: I²r
- Efficiency = V/E = R/(R + r)

The power to the outside is largest when R = r. The efficiency is then only 50%.

## When a part is added in parallel
The total resistance falls, so the current from the cell rises. Lost volts rise, and the terminal p.d. falls. The lamps that were on get dimmer. Write these steps in this order in an explanation.

## Common mistakes
- Saying that e.m.f. is a force.
- Saying that the terminal p.d. is always the e.m.f.
- Two cells in series: add both the e.m.f.s **and** the internal resistances.

# 10 | 48-49 | Kirchhoff’s laws, series and parallel
## The two laws
1. The sum of the currents **into** a junction equals the sum of the currents **out of** it. This follows from conservation of **charge**.
2. Around any closed loop, the sum of the e.m.f.s equals the sum of the p.d.s. This follows from conservation of **energy**.

## Resistors in series
The current I is the same. Second law: V = V₁ + V₂, so IR = IR₁ + IR₂. Divide by I: **R = R₁ + R₂**.

## Resistors in parallel
The p.d. V is the same. First law: I = I₁ + I₂, so V/R = V/R₁ + V/R₂. Divide by V: **1/R = 1/R₁ + 1/R₂**.

The total in parallel is always **smaller than the smallest** one. Two equal resistors give R/2, and n equal ones R/n.

## Signs in a loop
Choose a direction around the loop.
- A cell passed from − to + counts as +E. From + to − it counts as −E.
- A resistor passed with the current counts as a p.d. of +IR. Against the current it is −IR.

If a current comes out negative, it flows the other way. Your work is still right.

## Worked example
*A 12 V battery and a 4.0 V battery oppose each other in one loop with 2.0 Ω and 6.0 Ω.* 12 − 4.0 = I × 8.0, so I = **1.0 A**, in the direction of the 12 V battery.

*6.0 Ω and 3.0 Ω in parallel, then 4.0 Ω in series, across 12 V.* Parallel: 2.0 Ω. Total 6.0 Ω, current 2.0 A. The p.d. across the pair is 4.0 V, so the 6.0 Ω resistor carries **0.67 A**.

## Common mistakes
- Forgetting to turn 1/R upside down at the end.
- Adding the e.m.f.s of cells that oppose each other.
- Treating resistors as parallel only because they are drawn side by side. Follow the wires.

# 10 | 50-51 | Potential dividers and potentiometers
## Potential divider
Two resistors in series share the p.d. in the ratio of their resistances:

**V₁ = V × R₁/(R₁ + R₂)**

The larger resistance has the larger p.d.

![The output is the p.d. across R₂](figure-divider)

## With a sensor
Explain in this order:
1. It gets warmer (or brighter), so the **resistance** of the thermistor (or LDR) falls.
2. So its **share of the total resistance** falls.
3. So the p.d. across it falls, and the p.d. across the other resistor **rises**.

## When something is connected to the output
A lamp or a meter across R₂ is in parallel with it. The combined resistance is smaller, so the output p.d. falls. A voltmeter with a very large resistance changes almost nothing.

## Potentiometer
A uniform wire with a steady current has the same p.d. for each centimetre: the p.d. is **proportional to the length**.

To compare two e.m.f.s, move the contact until the galvanometer shows **zero**. This is a **null method**.
- At balance no current flows through the cell being tested, so its full e.m.f. is measured and its internal resistance does not matter.
- **E₁/E₂ = L₁/L₂**

There is a balance point only if the p.d. along the whole wire is larger than the e.m.f. being tested, and the same poles face each other.

## Worked example
*A 9.0 V supply, a fixed 2.0 kΩ resistor and a thermistor in series. The thermistor changes from 4.0 kΩ to 1.0 kΩ.* Its p.d. goes from 9.0 × 4.0/6.0 = **6.0 V** to 9.0 × 1.0/3.0 = **3.0 V**.

*A cell of 1.50 V balances at 60.0 cm and another at 48.0 cm.* E₂ = 1.50 × 48.0/60.0 = **1.20 V**.

## Common mistakes
- Putting the wrong resistor in the top of the fraction. Use the one that the output is across.
- Saying that the current in the whole circuit is zero at balance. Only the current through the **galvanometer** is zero.
- If the driver cell gets weaker, or a resistor is added to its circuit, the p.d. per centimetre falls and the balance length gets **longer**.

# 11 | 52-54 | The nuclear atom and radiation
## α-particle scattering
α-particles are fired at thin gold foil in a vacuum.

| What was seen | What it shows |
|---|---|
| Most go straight through | the atom is mostly empty space |
| A few are turned through small angles | there is a charged centre |
| Very few come back (more than 90°) | the nucleus is **very small**, holds most of the **mass** and is **charged** |

![α-particles and a gold nucleus](figure-scattering)

## The nucleus
- **Proton number Z**: number of protons. **Nucleon number A**: protons + neutrons.
- In the symbol ²³⁵₉₂U, the top number is A = 235 and the bottom number is Z = 92. Neutrons: 235 − 92 = 143.
- **Isotopes**: atoms of the same element (same number of protons) with **different numbers of neutrons**.
- **Unified atomic mass unit**: 1 u = 1.66 × 10⁻²⁷ kg, one twelfth of the mass of a carbon-12 atom.

## Radiation

| | What it is | Charge | Mass | Stopped by |
|---|---|---|---|---|
| α | helium nucleus: 2 protons, 2 neutrons | +2e | 4u | paper, a few cm of air |
| β⁻ | fast electron | −e | about u/2000 | a few mm of aluminium |
| β⁺ | fast positron | +e | about u/2000 | meets an electron and disappears |
| γ | electromagnetic wave | 0 | 0 | thick lead only reduces it |

## Decay equations
**Nucleon number and charge are conserved.** The top numbers add up to the same, and so do the bottom numbers.
- α: A falls by 4, Z falls by 2. Example: ²³⁸₉₂U → ²³⁴₉₀Th + ⁴₂α
- β⁻: A stays, Z rises by 1. An **electron antineutrino** comes out too. Example: ¹⁴₆C → ¹⁴₇N + ⁰₋₁β⁻ + antineutrino
- β⁺: A stays, Z falls by 1. An **electron neutrino** comes out too.
- γ: nothing changes except the energy.

## Energies
- α-particles from one kind of nucleus have **discrete** (fixed) energies.
- β-particles have a **continuous range** of energies, because the energy is shared with the (anti)neutrino. That is how the neutrino was predicted.

## Antiparticles
An antiparticle has the **same mass** and the **opposite charge**. The positron is the antiparticle of the electron.

## Worked example
*²³⁸₉₂U becomes ²⁰⁶₈₂Pb. How many α and β⁻ decays?* A falls by 32, so 32/4 = **8 α**. These lower Z by 16, to 76. To reach 82 it needs **6 β⁻**.

## Common mistakes
- Saying that most α-particles "bounce back".
- Forgetting the neutrino or antineutrino, or mixing them up: β⁻ goes with the **anti**neutrino.
- Calling A the number of neutrons.

# 11 | 55-56 | Quarks, hadrons and leptons
## Fundamental particles
A fundamental particle is not made of smaller ones. Quarks and leptons are fundamental. **Protons and neutrons are not.**

![The quarks inside (u: up, d: down, d̄: anti-down)](figure-quarks)

## Quarks

| Flavour | Charge |
|---|---|
| up, charm, top | +⅔e |
| down, strange, bottom | −⅓e |

An antiquark has the opposite charge: anti-up −⅔e, anti-down +⅓e.

## Hadrons
Particles made of quarks are **hadrons**. There are two kinds:
- **Baryon**: three quarks. Proton = **uud** (⅔ + ⅔ − ⅓ = +1). Neutron = **udd** (⅔ − ⅓ − ⅓ = 0). Three antiquarks make an antibaryon.
- **Meson**: one quark and one antiquark.

## Leptons
Electrons and neutrinos are **leptons**. They are fundamental, and not made of quarks. Their antiparticles are leptons too.

## Beta decay with quarks
- **β⁻**: a neutron becomes a proton. One **down quark becomes an up quark**: d → u + β⁻ + electron antineutrino. Charge: −⅓ = +⅔ − 1.
- **β⁺**: a proton becomes a neutron. One **up quark becomes a down quark**: u → d + β⁺ + electron neutrino. Charge: +⅔ = −⅓ + 1.

## Worked example
*A meson has charge +1 and contains an up quark. What may the other one be?* It needs +⅓: an antiquark with charge +⅓, so **anti-down** (or anti-strange or anti-bottom).

*A baryon is made of three strange quarks. Find its charge.* 3 × (−⅓) = **−1e**.

## Common mistakes
- Giving a meson two quarks. It is a quark **and an antiquark**.
- Calling the electron a hadron, or the neutron fundamental.
- Describing β⁻ decay only as "a neutron becomes a proton" when the question asks for the change of quarks.
