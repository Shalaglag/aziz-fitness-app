/* ExerciseSubs: curated replacement suggestions for every exercise in the logger library.
 * Plain JS, no imports, no network, no AI. Exposes window.ExerciseSubs (or module.exports in Node).
 *
 * How a suggestion is chosen (see README "Suggested by Mizan" and docs/exercise-substitutions.md):
 * 1. Every library exercise is hand-assigned a movement PATTERN (what the lift does: flat press,
 *    vertical pull, overhead triceps extension, knee flexion…) and a VARIANT (angle, grip, support).
 * 2. Candidates come only from the same pattern, or from a hand-listed RELATED pattern with its own
 *    closeness score and wording (e.g. incline press -> flat press). Never from a broad muscle label.
 * 3. Rank: pattern closeness, same variant, equipment similarity, then lifts the person has logged
 *    before (the kit exists at their gym). Lifts already in the session and hinges are never offered.
 * 4. Below MIN_SCORE nothing is suggested and the exercise is reported as a coverage gap.
 */
(function (root) {
  'use strict';

  // name | equipment | pattern | variant | flags (! = never suggested as a replacement: skill lift or
  // weak stand-in; h = hip hinge, never suggested and only replaced with non-hinge options;
  // + = added from the TalktoFit catalogue: offered after the original lifts when replacing an original lift)
  const SRC = `
Bench Press (Barbell)|Barbell|press-flat|bar
Bench Press (Dumbbell)|Dumbbell|press-flat|db
Bench Press (Smith Machine)|Smith machine|press-flat|bar
Chest Press (Machine)|Machine|press-flat|machine
Gundam Chest Press (Machine)|Machine|press-flat|machine
Chest Press (Plate-loaded)|Plate-loaded|press-flat|machine
Flat Chest Press (Plate-loaded)|Plate-loaded|press-flat|machine
Chest Press (Cable)|Cable|press-flat|cable
Floor Press (Barbell)|Barbell|press-flat|partial
Push Up|Bodyweight|press-flat|pushup
Wide Push Up|Bodyweight|press-flat|pushup
Incline Push Up|Bodyweight|press-flat|pushup-easy
Incline Bench Press (Barbell)|Barbell|press-incline|bar
Incline Bench Press (Dumbbell)|Dumbbell|press-incline|db
Incline Bench Press (Smith Machine)|Smith machine|press-incline|bar
Incline Chest Press (Machine)|Machine|press-incline|machine
Incline Chest Press (Plate-loaded)|Plate-loaded|press-incline|machine
Landmine Press|Barbell|press-incline|landmine
Decline Push Up|Bodyweight|press-incline|pushup
Decline Bench Press (Barbell)|Barbell|press-decline|bar
Decline Bench Press (Dumbbell)|Dumbbell|press-decline|db
Decline Bench Press (Smith Machine)|Smith machine|press-decline|bar
Decline Chest Press (Machine)|Machine|press-decline|machine
Chest Dip|Bodyweight|press-decline|dip
Weighted Dip|Bodyweight|press-decline|dip
Chest Fly (Dumbbell)|Dumbbell|fly|flat
Pec Deck (Machine)|Machine|fly|flat
Cable Crossover|Cable|fly|flat
Chest Fly (Cable)|Cable|fly|flat
Low-to-High Cable Fly|Cable|fly|incline
Incline Cable Fly|Cable|fly|incline
Incline Chest Fly (Dumbbell)|Dumbbell|fly|incline
Svend Press (Plate)|Plate-loaded|fly|squeeze|!
Pullover (Dumbbell)|Dumbbell|pullover|free
Pullover (Machine)|Machine|pullover|guided
Pullover (Cable)|Cable|pullover|guided
Straight-Arm Pulldown (Cable)|Cable|pullover|guided
Straight-Arm Pulldown (Rope)|Cable|pullover|guided
Lat Pulldown - Wide Grip (Cable)|Cable|vpull|wide
Lat Pulldown (Machine)|Machine|vpull|wide
Lat Pulldown (Plate-loaded)|Plate-loaded|vpull|wide
Pull Up|Bodyweight|vpull|wide
Pull Up (Wide Grip)|Bodyweight|vpull|wide
Pull Up (Weighted)|Bodyweight|vpull|wide
Assisted Pull Up (Machine)|Assisted|vpull|wide
Lat Pulldown - Close Grip (Cable)|Cable|vpull|neutral
Lat Pulldown (V-Bar)|Cable|vpull|neutral
Lat Pulldown (Neutral Grip)|Cable|vpull|neutral
Pull Up (Neutral Grip)|Bodyweight|vpull|neutral
Lat Pulldown (Reverse Grip)|Cable|vpull|under
Chin Up|Bodyweight|vpull|under
Chin Up (Weighted)|Bodyweight|vpull|under
Lat Pulldown - Single Arm (Cable)|Cable|vpull|single
Iso-Lateral High Row (Plate-loaded)|Plate-loaded|vpull|highrow
High Row (Machine)|Machine|vpull|highrow
Seated Row (Cable)|Cable|row|seated
Seated Row (Wide Grip, Cable)|Cable|row|seated-wide
Seated Row (Neutral Grip, Cable)|Cable|row|seated
Seated Row (Single Arm, Cable)|Cable|row|single
Seated Row (Machine)|Machine|row|supported
Low Row (Machine)|Machine|row|supported
Iso-Lateral Low Row (Plate-loaded)|Plate-loaded|row|supported
Chest-Supported Row (Machine)|Machine|row|supported
Chest-Supported Row (Dumbbell)|Dumbbell|row|supported
Chest-Supported Row (Plate-loaded)|Plate-loaded|row|supported
Chest-Supported T-Bar Row (Machine)|Plate-loaded|row|supported
T-Bar Row|Plate-loaded|row|bent
Bent Over Row (Barbell)|Barbell|row|bent
Bent Over Row (Reverse Grip, Barbell)|Barbell|row|bent
Pendlay Row (Barbell)|Barbell|row|bent
Bent Over Row (Dumbbell)|Dumbbell|row|bent
Row (Smith Machine)|Smith machine|row|bent
Landmine Row|Barbell|row|bent
One-Arm Row (Dumbbell)|Dumbbell|row|single
Meadows Row|Barbell|row|single
Standing Row (Cable)|Cable|row|seated
Inverted Row|Bodyweight|row|bodyweight
Shrug (Machine)|Machine|shrug|guided
Shrug (Dumbbell)|Dumbbell|shrug|free
Shrug (Barbell)|Barbell|shrug|free
Shrug (Smith Machine)|Smith machine|shrug|guided
Shrug (Cable)|Cable|shrug|guided
Farmer's Walk|Dumbbell|carry|carry
Dead Hang|Bodyweight|grip|hang|!
Deadlift (Barbell)|Barbell|hinge-full|bar|h
Sumo Deadlift (Barbell)|Barbell|hinge-full|bar|h
Trap Bar Deadlift|Barbell|hinge-full|bar|h
Deficit Deadlift (Barbell)|Barbell|hinge-full|bar|h
Rack Pull (Barbell)|Barbell|hinge-full|bar|h
Deadlift (Smith Machine)|Smith machine|hinge-full|bar|h
Deadlift (Dumbbell)|Dumbbell|hinge-full|db|h
Romanian Deadlift (Barbell)|Barbell|hinge-ham|bar|h
Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|db|h
Romanian Deadlift (Smith Machine)|Smith machine|hinge-ham|bar|h
Stiff-Leg Deadlift (Barbell)|Barbell|hinge-ham|bar|h
Good Morning (Barbell)|Barbell|hinge-ham|bar|h
Single-Leg Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|single|h
Glute-Ham Raise|Bodyweight|hinge-ham|bodyweight|h
Nordic Curl|Reps only|hinge-ham|bodyweight|h
Back Extension|Bodyweight|hinge-back|bodyweight|h
Hyperextension (Weighted)|Bodyweight|hinge-back|bodyweight|h
Back Extension (Machine)|Machine|hinge-back|machine|h
Reverse Hyper (Machine)|Machine|hinge-glute|machine|h
Hip Thrust (Barbell)|Barbell|hinge-glute|bar|h
Hip Thrust (Machine)|Machine|hinge-glute|machine|h
Hip Thrust (Smith Machine)|Smith machine|hinge-glute|bar|h
Hip Thrust (Dumbbell)|Dumbbell|hinge-glute|db|h
Single Leg Hip Thrust|Bodyweight|hinge-glute|single|h
Glute Bridge (Barbell)|Barbell|hinge-glute|bar|h
Glute Bridge|Bodyweight|hinge-glute|bodyweight|h
Frog Pump|Bodyweight|hinge-glute|bodyweight|h
Cable Pull-Through|Cable|hinge-glute|cable|h
Kettlebell Swing|Kettlebell|hinge-glute|power|h
Overhead Press (Barbell)|Barbell|ohp|standing
Overhead Press (Dumbbell)|Dumbbell|ohp|standing
Seated Overhead Press (Dumbbell)|Dumbbell|ohp|seated
Seated Overhead Press (Barbell)|Barbell|ohp|seated
Shoulder Press (Machine)|Machine|ohp|seated
Shoulder Press (Plate-loaded)|Plate-loaded|ohp|seated
Overhead Press (Smith Machine)|Smith machine|ohp|seated
Seated Overhead Press (Smith Machine)|Smith machine|ohp|seated
Arnold Press (Dumbbell)|Dumbbell|ohp|seated
Landmine Shoulder Press|Barbell|ohp|landmine
Push Press (Barbell)|Barbell|ohp|power|!
Lateral Raise (Dumbbell)|Dumbbell|lateral|raise
Lateral Raise (Seated, Dumbbell)|Dumbbell|lateral|raise
Lateral Raise (Cable)|Cable|lateral|raise
Lateral Raise (Single Arm, Cable)|Cable|lateral|raise
Lateral Raise (Machine)|Machine|lateral|raise
Standing Lateral Raise (Machine)|Machine|lateral|raise
Lateral Raise (Plate-loaded)|Plate-loaded|lateral|raise
Y Raise (Cable)|Cable|lateral|y
Upright Row (Barbell)|Barbell|upright|pull
Upright Row (Dumbbell)|Dumbbell|upright|pull
Upright Row (Cable)|Cable|upright|pull
Front Raise (Dumbbell)|Dumbbell|front|raise
Front Raise (Cable)|Cable|front|raise
Front Raise (Rope, Cable)|Cable|front|raise
Front Raise (Barbell)|Barbell|front|raise
Front Raise (Plate)|Plate-loaded|front|raise
Reverse Fly (Machine)|Machine|rear|fly
Reverse Fly (Dumbbell)|Dumbbell|rear|fly
Reverse Fly (Seated, Dumbbell)|Dumbbell|rear|fly
Reverse Fly (Incline, Dumbbell)|Dumbbell|rear|fly
Reverse Fly (Cable)|Cable|rear|fly
Face Pull (Cable)|Cable|rear|facepull
Rear Delt Row (Dumbbell)|Dumbbell|rear|row
Rotator Cuff External Rotation (Cable)|Cable|cuff|er
Bicep Curl (Barbell)|Barbell|curl|standard
Bicep Curl (EZ Bar)|Barbell|curl|standard
Bicep Curl (Dumbbell)|Dumbbell|curl|standard
Bicep Curl (Seated, Dumbbell)|Dumbbell|curl|standard
Bicep Curl (Cable)|Cable|curl|standard
Standing Bicep Curl (Cable)|Cable|curl|standard
Bicep Curl (Single Arm, Cable)|Cable|curl|standard
Bicep Curl (Rope, Cable)|Cable|curl|standard
Curl (Smith Machine)|Smith machine|curl|standard
Drag Curl (Barbell)|Barbell|curl|drag
Incline Curl (Dumbbell)|Dumbbell|curl|stretch
Bayesian Curl (Cable)|Cable|curl|stretch
Preacher Curl (Machine)|Machine|curl|preacher
Seated Bicep Curl (Machine)|Machine|curl|preacher
Preacher Curl (EZ Bar)|Barbell|curl|preacher
Preacher Curl (Barbell)|Barbell|curl|preacher
Preacher Curl (Dumbbell)|Dumbbell|curl|preacher
Preacher Curl (Cable)|Cable|curl|preacher
Spider Curl (Dumbbell)|Dumbbell|curl|preacher
Concentration Curl (Dumbbell)|Dumbbell|curl|preacher
Overhead Cable Curl|Cable|curl|preacher
Hammer Curl (Dumbbell)|Dumbbell|hammer|neutral
Hammer Curl (Cable Rope)|Cable|hammer|neutral
Hammer Curl (Cross Body, Dumbbell)|Dumbbell|hammer|neutral
Incline Hammer Curl (Dumbbell)|Dumbbell|hammer|neutral
Zottman Curl (Dumbbell)|Dumbbell|hammer|reverse
Reverse Curl (EZ Bar)|Barbell|hammer|reverse
Reverse Curl (Barbell)|Barbell|hammer|reverse
Reverse Curl (Cable)|Cable|hammer|reverse
Wrist Curl (Dumbbell)|Dumbbell|wrist-flex|curl
Wrist Curl (Barbell)|Barbell|wrist-flex|curl
Reverse Wrist Curl (Dumbbell)|Dumbbell|wrist-ext|curl
Reverse Wrist Curl (Barbell)|Barbell|wrist-ext|curl
Close-Grip Bench Press (Barbell)|Barbell|tri-press|bar
Close-Grip Bench Press (Smith Machine)|Smith machine|tri-press|bar
JM Press (Barbell)|Barbell|tri-press|bar
Close-Grip Push Up|Bodyweight|tri-press|pushup
Diamond Push Up|Bodyweight|tri-press|pushup
Triceps Dip|Bodyweight|tri-dip|bodyweight
Bench Dip|Bodyweight|tri-dip|bodyweight
Triceps Dip (Machine)|Machine|tri-dip|machine
Triceps Dip (Plate-loaded Machine)|Plate-loaded|tri-dip|machine
Triceps Pushdown (Straight Bar)|Cable|pushdown|bar
Triceps Pushdown (V-Bar)|Cable|pushdown|bar
Triceps Pushdown (Reverse Grip)|Cable|pushdown|bar
Triceps Rope Pushdown (Cable)|Cable|pushdown|rope
Single-Arm Pushdown (Cable)|Cable|pushdown|single
Triceps Kickback (Dumbbell)|Dumbbell|kickback|kickback
Triceps Kickback (Cable)|Cable|kickback|kickback
Triceps Extension (Cable)|Cable|tri-overhead|cable
Overhead Triceps Extension (Dumbbell)|Dumbbell|tri-overhead|free
Overhead Triceps Extension (Single Arm, Dumbbell)|Dumbbell|tri-overhead|free
Overhead Triceps Extension (EZ Bar)|Barbell|tri-overhead|free
Triceps Extension (Machine)|Machine|tri-overhead|machine
Skull Crusher (EZ Bar)|Barbell|tri-lying|free
Skull Crusher (Dumbbell)|Dumbbell|tri-lying|free
Lying Triceps Extension (Dumbbell)|Dumbbell|tri-lying|free
Skull Crusher (Cable)|Cable|tri-lying|cable
Squat (Barbell)|Barbell|squat|bar
Box Squat (Barbell)|Barbell|squat|bar
Squat (Smith Machine)|Smith machine|squat|guided
Front Squat (Barbell)|Barbell|squat|front
Front Squat (Smith Machine)|Smith machine|squat|front
Zercher Squat (Barbell)|Barbell|squat|front|!
Overhead Squat (Barbell)|Barbell|squat|overhead|!
Hack Squat (Machine)|Machine|squat|machine
Pendulum Squat (Machine)|Machine|squat|machine
Squat (Machine)|Machine|squat|machine
Belt Squat (Machine)|Machine|squat|belt
Hack Squat (Barbell)|Barbell|squat|bar|!
Goblet Squat (Dumbbell)|Dumbbell|squat|goblet
Goblet Squat (Kettlebell)|Kettlebell|squat|goblet
Squat (Dumbbell)|Dumbbell|squat|goblet
Sumo Squat (Dumbbell)|Dumbbell|squat|sumo
Bodyweight Squat|Bodyweight|squat|bodyweight
Wall Sit|Duration|squat|hold|!
Leg Press (Machine)|Machine|legpress|both
Leg Press (Horizontal)|Machine|legpress|both
Leg Press (Single Leg)|Machine|legpress|single
Bulgarian Split Squat (Dumbbell)|Dumbbell|lunge|split
Bulgarian Split Squat (Smith Machine)|Smith machine|lunge|split
Bulgarian Split Squat (Barbell)|Barbell|lunge|split
Split Squat (Dumbbell)|Dumbbell|lunge|split
Split Squat (Smith Machine)|Smith machine|lunge|split
Reverse Lunge (Dumbbell)|Dumbbell|lunge|reverse
Reverse Lunge (Barbell)|Barbell|lunge|reverse
Reverse Lunge (Smith Machine)|Smith machine|lunge|reverse
Lunge (Dumbbell)|Dumbbell|lunge|forward
Lunge (Barbell)|Barbell|lunge|forward
Walking Lunge (Dumbbell)|Dumbbell|lunge|forward
Step Up (Dumbbell)|Dumbbell|lunge|step
Step Up (Barbell)|Barbell|lunge|step
Step Up (Weighted Glute Focus)|Dumbbell|lunge|step
Leg Extension (Machine)|Machine|knee-ext|machine
Single Leg Extension (Machine)|Machine|knee-ext|single
Sissy Squat|Bodyweight|knee-ext|bodyweight
Lying Leg Curl (Machine)|Machine|leg-curl|lying
Lying Leg Curl (Single Leg)|Machine|leg-curl|lying
Seated Leg Curl (Machine)|Machine|leg-curl|seated
Seated Leg Curl (Single Leg)|Machine|leg-curl|seated
Standing Leg Curl (Machine)|Machine|leg-curl|standing
Leg Curl (Cable)|Cable|leg-curl|standing
Leg Curl (Plate-loaded)|Plate-loaded|leg-curl|lying
Glute Kickback (Machine)|Machine|kickback-glute|kick
Glute Kickback (Cable)|Cable|kickback-glute|kick
Glute Kickback (Smith Machine)|Smith machine|kickback-glute|kick
Donkey Kick (Cable)|Cable|kickback-glute|kick
Hip Abductor (Machine)|Machine|abduction|out
Hip Abduction (Cable)|Cable|abduction|out
Hip Adductor (Machine)|Machine|adduction|in
Hip Adduction (Cable)|Cable|adduction|in
Copenhagen Plank|Duration|adduction|hold
Standing Calf Raise (Machine)|Machine|calf|straight
Calf Press (Leg Press)|Machine|calf|straight
Calf Raise (Smith Machine)|Smith machine|calf|straight
Donkey Calf Raise (Machine)|Machine|calf|straight
Calf Raise (Hack Squat)|Machine|calf|straight
Calf Raise (Barbell)|Barbell|calf|straight
Calf Raise (Dumbbell, Single Leg)|Dumbbell|calf|straight
Calf Raise (Bodyweight)|Bodyweight|calf|straight
Seated Calf Raise (Machine)|Machine|calf|bent
Seated Abs (Machine)|Machine|crunch|loaded
Cable Crunch|Cable|crunch|loaded
Cable Crunch (Standing)|Cable|crunch|loaded
Decline Crunch|Reps only|crunch|bodyweight
Crunch|Reps only|crunch|bodyweight
Sit Up|Reps only|crunch|bodyweight
Decline Sit Up|Reps only|crunch|bodyweight
V Up|Reps only|crunch|bodyweight
Hanging Leg Raise|Reps only|leg-raise|hanging
Hanging Knee Raise|Reps only|leg-raise|hanging
Captain's Chair Leg Raise|Reps only|leg-raise|hanging
Toes to Bar|Reps only|leg-raise|hanging
Lying Leg Raise|Reps only|leg-raise|lying
Reverse Crunch|Reps only|leg-raise|lying
Flutter Kick|Reps only|leg-raise|lying
Dragon Flag|Reps only|leg-raise|lying|!
Plank|Duration|anti-ext|hold
Hollow Hold|Duration|anti-ext|hold
Dead Bug|Reps only|anti-ext|moving
Mountain Climber|Reps only|anti-ext|moving
Ab Wheel Rollout|Reps only|anti-ext|rollout
Ab Wheel Rollout (Standing)|Reps only|anti-ext|rollout|!
Bird Dog|Reps only|anti-ext|backstab
Russian Twist|Reps only|rotation|twist
Russian Twist (Weighted)|Dumbbell|rotation|twist
Bicycle Crunch|Reps only|rotation|twist
Cable Woodchop|Cable|rotation|loaded
Torso Rotation (Machine)|Machine|rotation|loaded
Pallof Press (Cable)|Cable|rotation|anti
Side Plank|Duration|side|hold
Side Bend (Dumbbell)|Dumbbell|side|bend
Oblique Crunch (Machine)|Machine|side|bend
Treadmill (Incline Walk)|Cardio|cardio-walk|indoor
Walking (Outdoor)|Cardio|cardio-walk|outdoor
Stair Climber|Cardio|cardio-walk|stairs
Stair Climber (Stepmill)|Cardio|cardio-walk|stairs
Treadmill Run|Cardio|cardio-run|indoor
Running (Outdoor)|Cardio|cardio-run|outdoor
Jump Rope|Cardio|cardio-run|rope
Stationary Bike|Cardio|cardio-cycle|indoor
Cycling (Outdoor)|Cardio|cardio-cycle|outdoor
Air Bike|Cardio|cardio-cycle|arms
Rowing Machine|Cardio|cardio-full|row
Ski Erg|Cardio|cardio-full|ski
Elliptical|Cardio|cardio-full|elliptical
Swimming|Cardio|cardio-full|swim|!
Burpee|Reps only|conditioning|burpee|!
Thruster (Barbell)|Barbell|complex|thruster|!
Power Clean (Barbell)|Barbell|olympic|clean|!
Turkish Get-Up (Kettlebell)|Kettlebell|getup|getup|!
Pause Squat (Barbell)|Barbell|squat|bar|+
Banded Back Squat (Barbell)|Barbell|squat|bar|!+
Box Squat (Bodyweight)|Bodyweight|squat|bodyweight|+
Squat to Stand|Reps only|mob-hip|drill|+
Front Squat (Dumbbell)|Dumbbell|squat|front|+
Tempo Front Squat (Dumbbell)|Dumbbell|squat|front|+
Heel-Elevated Front Squat (Dumbbell)|Dumbbell|squat|front|+
Prying Goblet Squat (Kettlebell)|Kettlebell|squat|goblet|!+
Overhead Squat (Dumbbell)|Dumbbell|squat|overhead|!+
Thruster (Kettlebell)|Kettlebell|complex|thruster|!+
Thruster (Dumbbell)|Dumbbell|complex|thruster|+
Squat (Band)|Band|squat|bodyweight|+
Squat to Calf Raise|Bodyweight|squat|bodyweight|+
Lunge (Bodyweight)|Bodyweight|lunge|forward|+
Goblet Lunge (Dumbbell)|Dumbbell|lunge|forward|+
Lunge (Plate)|Plate-loaded|lunge|forward|!+
Reverse Lunge (Bodyweight)|Bodyweight|lunge|reverse|+
Alternating Reverse Lunge (Bodyweight)|Bodyweight|lunge|reverse|+
Goblet Reverse Lunge (Dumbbell)|Dumbbell|lunge|reverse|+
Deficit Reverse Lunge (Bodyweight)|Bodyweight|lunge|reverse|+
Goblet Curtsy Lunge (Dumbbell)|Dumbbell|lunge|reverse|+
Curtsy Lunge (Kettlebell)|Kettlebell|lunge|reverse|+
Walking Lunge (Bodyweight)|Bodyweight|lunge|forward|+
Walking Lunge (Barbell)|Barbell|lunge|forward|+
Walking Lunge (Kettlebell)|Kettlebell|lunge|forward|+
Walking Lunge with Twist (Medicine Ball)|Reps only|lunge|forward|!+
Split Squat (Barbell)|Barbell|lunge|split|+
Goblet Split Squat (Dumbbell)|Dumbbell|lunge|split|+
Split Squat Hold|Duration|lunge|split|!+
Front-Foot-Elevated Split Squat (Dumbbell)|Dumbbell|lunge|split|+
Bulgarian Split Squat (Bodyweight)|Bodyweight|lunge|split|+
Goblet Bulgarian Split Squat (Dumbbell)|Dumbbell|lunge|split|+
Assisted Bulgarian Split Squat (Kettlebell)|Kettlebell|lunge|split|+
Step Up (Bodyweight)|Bodyweight|lunge|step|+
Low Step Up (Dumbbell)|Dumbbell|lunge|step|+
Step Up with Knee Drive (Bodyweight)|Bodyweight|lunge|step|+
Step Up with Knee Drive (Barbell)|Barbell|lunge|step|+
Front Rack Step Up with Knee Drive (Barbell)|Barbell|lunge|step|!+
Pistol Squat|Bodyweight|lunge|single|!+
Assisted Pistol Squat|Bodyweight|lunge|single|+
Single-Leg Squat to Low Box (Barbell)|Barbell|lunge|single|!+
Single-Leg Step Down|Bodyweight|lunge|step|+
Lateral Lunge (Bodyweight)|Bodyweight|lunge|side|+
Lateral Lunge (Dumbbell)|Dumbbell|lunge|side|+
Cossack Squat|Bodyweight|lunge|side|+
Cossack Squat (Dumbbell)|Dumbbell|lunge|side|+
Reverse Hack Squat (Machine)|Machine|squat|machine|+
Goblet Sissy Squat (Machine)|Machine|knee-ext|bodyweight|+
Leg Extension (Plate-loaded)|Plate-loaded|knee-ext|machine|+
Lying Leg Curl (Dumbbell)|Dumbbell|leg-curl|lying|+
Lying Leg Curl (Band)|Band|leg-curl|lying|+
Lying Leg Curl (Single Leg, Cable)|Cable|leg-curl|lying|+
Assisted Nordic Curl (Lowering Only)|Reps only|hinge-ham|bodyweight|h+
Towel Slide Leg Curl|Bodyweight|leg-curl|slide|!+
Snatch-Grip Deadlift (Barbell)|Barbell|hinge-full|bar|h+
Speed Romanian Deadlift (Barbell)|Barbell|hinge-ham|bar|h+
Deficit Romanian Deadlift (Barbell)|Barbell|hinge-ham|bar|h+
Sumo Romanian Deadlift (Smith Machine)|Smith machine|hinge-ham|bar|h+
Stiff-Leg Deadlift (Dumbbell)|Dumbbell|hinge-ham|db|h+
Deficit Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|db|h+
Romanian Deadlift (Kettlebell)|Kettlebell|hinge-ham|db|h+
Deadlift (Bodyweight)|Bodyweight|hinge-ham|bodyweight|h+
Cross-Body Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|db|h+
Kickstand Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|single|h+
Single-Leg Romanian Deadlift (Bodyweight)|Bodyweight|hinge-ham|single|h+
Deficit Single-Leg Romanian Deadlift (Dumbbell)|Dumbbell|hinge-ham|single|h+
Jefferson Curl (Barbell)|Barbell|hinge-back|free|h+
Jefferson Curl (Bodyweight)|Bodyweight|hinge-back|bodyweight|h+
Jefferson Curl (Dumbbell)|Dumbbell|hinge-back|free|h+
Jefferson Curl (Kettlebell)|Kettlebell|hinge-back|free|h+
Good Morning (Dumbbell)|Dumbbell|hinge-ham|db|h+
Good Morning (Band)|Band|hinge-ham|bodyweight|h+
Romanian Deadlift (Band)|Band|hinge-ham|bodyweight|h+
Hip Hinge Drill|Reps only|hinge-ham|bodyweight|h+
Romanian Deadlift Hamstring Sweeps|Reps only|hinge-ham|bodyweight|h+
Sumo Deadlift (Kettlebell)|Kettlebell|hinge-full|db|h+
Farmer's Walk (Kettlebell)|Kettlebell|carry|carry|+
Farmer's Walk (Trap Bar)|Barbell|carry|carry|+
Suitcase Carry (Dumbbell)|Dumbbell|carry|side|+
Suitcase Carry (Kettlebell)|Kettlebell|carry|side|+
Pull-Through (Band)|Band|hinge-glute|cable|h+
Romanian Deadlift (Plate-loaded)|Plate-loaded|hinge-ham|bar|h+
Glute Bridge (Band)|Band|hinge-glute|bodyweight|h+
Single Leg Glute Bridge|Bodyweight|hinge-glute|single|h+
B-Stance Hip Thrust (Barbell)|Barbell|hinge-glute|single|h+
Single Leg Hip Thrust (Dumbbell)|Dumbbell|hinge-glute|single|h+
Hip Thrust (Kettlebell)|Kettlebell|hinge-glute|db|h+
Heels-Elevated Hip Thrust (Dumbbell)|Dumbbell|hinge-glute|db|h+
Figure-Four Hip Thrust (Dumbbell)|Dumbbell|hinge-glute|single|h+
Feet-Elevated Glute Bridge (Dumbbell)|Dumbbell|hinge-glute|db|h+
Slider Leg Curl (Single Leg)|Bodyweight|leg-curl|slide|!+
Stability Ball Leg Curl|Bodyweight|leg-curl|slide|!+
B-Stance Back Extension|Bodyweight|hinge-back|bodyweight|h+
Roman Chair Side Bend|Reps only|side|bend|!+
Superman|Reps only|hinge-back|bodyweight|h+
Superman (Dumbbell)|Dumbbell|hinge-back|bodyweight|h+
Clamshell (Band)|Band|abduction|out|+
Hip Abduction (Bodyweight)|Bodyweight|abduction|out|+
Hip Abduction (Band)|Band|abduction|out|+
Straight-Leg Kickback on Bench (Cable)|Cable|kickback-glute|kick|+
Fire Hydrant|Bodyweight|abduction|out|+
Donkey Kick (Bodyweight)|Bodyweight|kickback-glute|kick|+
Hip Circles|Reps only|mob-hip|drill|+
Slider Adductor Slide|Bodyweight|adduction|in|+
Monster Walk (Band)|Band|abduction|out|+
Calf Raise (Kettlebell)|Kettlebell|calf|straight|+
Calf Raise (Bodyweight, Single Leg)|Bodyweight|calf|straight|+
Calf Lowering (Slow)|Bodyweight|calf|straight|!+
Shrug (Standing Calf Machine)|Machine|shrug|guided|!+
Bent-Knee Calf Raise (Bodyweight)|Bodyweight|calf|bent|+
Donkey Calf Raise (Bodyweight)|Bodyweight|calf|straight|+
Tibialis Raise|Bodyweight|tib|raise|+
Tibialis Raise (Dumbbell)|Dumbbell|tib|raise|+
Tibialis Lowering (Band)|Band|tib|raise|+
Wide-Grip Bench Press (Barbell)|Barbell|press-flat|bar|+
Reverse-Grip Bench Press (Barbell)|Barbell|press-flat|bar|!+
High Incline Bench Press (Barbell)|Barbell|press-incline|bar|+
Neutral-Grip Bench Press (Dumbbell)|Dumbbell|press-flat|db|+
Neutral-Grip High Incline Bench Press (Dumbbell)|Dumbbell|press-incline|db|+
Floor Press (Dumbbell)|Dumbbell|press-flat|partial|+
Single-Arm Bench Press (Dumbbell)|Dumbbell|press-flat|db|+
Bench Press (Kettlebell)|Kettlebell|press-flat|db|+
Incline Bench Press (Kettlebell)|Kettlebell|press-incline|db|+
Floor Press (Kettlebell)|Kettlebell|press-flat|partial|+
Decline Chest Fly (Dumbbell)|Dumbbell|fly|decline|+
Incline Fly with Twist (Dumbbell)|Dumbbell|fly|incline|+
Bench Chest Fly (Cable)|Cable|fly|flat|+
Bench Press (Cable)|Cable|press-flat|cable|+
Incline Bench Press (Cable)|Cable|press-incline|machine|+
Decline Bench Press (Cable)|Cable|press-decline|machine|+
Pullover (Barbell)|Barbell|pullover|free|+
Front Raise and Pullover (Barbell)|Barbell|pullover|free|!+
Pullover (Band)|Band|pullover|guided|+
Skull Crusher (Barbell)|Barbell|tri-lying|free|+
Decline Skull Crusher (Dumbbell)|Dumbbell|tri-lying|free|+
Tate Press (Dumbbell)|Dumbbell|tri-lying|free|+
Knee Push Up|Bodyweight|press-flat|pushup-easy|+
Close-Grip Incline Push Up|Bodyweight|tri-press|pushup|+
Wide Incline Push Up|Bodyweight|press-flat|pushup-easy|+
Decline Push Up (Stability Ball)|Bodyweight|press-incline|pushup|+
Close-Grip Push Up on Dumbbells|Bodyweight|tri-press|pushup|+
Plyometric Push Up (Kettlebell)|Reps only|plyo-push|jump|!+
Reverse-Grip Incline Push Up|Bodyweight|press-flat|pushup-easy|+
Archer Push Up|Bodyweight|press-flat|pushup|!+
Push Up Plus|Bodyweight|press-flat|pushup|+
Plyometric Push Up|Reps only|plyo-push|jump|+
Incline Push Up Depth Jump|Reps only|plyo-push|jump|+
Pike Push Up|Bodyweight|ohp|bodyweight|+
Parallel Bar Support Hold|Duration|tri-dip|hold|!+
Incline Chest Press (Single Arm, Machine)|Machine|press-incline|machine|+
High-to-Low Cable Fly|Cable|fly|decline|+
Single-Arm Cable Fly|Cable|fly|flat|+
Chest Press (Single Arm, Cable)|Cable|press-flat|cable|+
Z Press (Barbell)|Barbell|ohp|floor|+
Behind-the-Neck Press (Barbell)|Barbell|ohp|standing|!+
Bradford Press (Barbell)|Barbell|ohp|standing|!+
Neutral-Grip Overhead Press (Dumbbell)|Dumbbell|ohp|standing|+
Overhead Press (Single Arm, Dumbbell)|Dumbbell|ohp|standing|+
Neutral-Grip Overhead Press (Single Arm, Dumbbell)|Dumbbell|ohp|standing|+
Alternating Overhead Press (Dumbbell)|Dumbbell|ohp|standing|+
Overhead Press (Kettlebell)|Kettlebell|ohp|standing|+
Seated Overhead Press (Kettlebell)|Kettlebell|ohp|seated|+
Overhead Press to the Side (Single Arm, Kettlebell)|Kettlebell|ohp|standing|+
Push Press (Dumbbell)|Dumbbell|ohp|power|!+
Push Press (Kettlebell)|Kettlebell|ohp|power|!+
Overhead Press (Cable)|Cable|ohp|standing|+
Overhead Press (Band)|Band|ohp|standing|+
Full-Range Lateral Raise (Seated, Dumbbell)|Dumbbell|lateral|raise|+
Lateral Raise (Band)|Band|lateral|raise|+
Lateral Raise (Single Arm, Band)|Band|lateral|raise|+
Leaning Lateral Raise (Dumbbell)|Dumbbell|lateral|raise|+
Leaning Lateral Raise (Cable)|Cable|lateral|raise|+
Lying Lateral Raise (Dumbbell)|Dumbbell|lateral|raise|+
Lying Rear Lateral Raise (Single Arm, Dumbbell)|Dumbbell|rear|fly|+
Incline Lateral Raise (Single Arm, Dumbbell)|Dumbbell|lateral|raise|+
Front Raise (Kettlebell)|Kettlebell|front|raise|+
Lateral Raise to Front Raise (Dumbbell)|Dumbbell|lateral|raise|!+
Incline Front Raise (Dumbbell)|Dumbbell|front|raise|+
Prone Y-T Raise|Reps only|rear|fly|+
Anti-Gravity Press (Barbell)|Barbell|ohp|floor|!+
Upright Row (EZ Bar)|Barbell|upright|pull|+
Upright Row (Single Arm, Dumbbell)|Dumbbell|upright|pull|+
Upright Row (Rope, Cable)|Cable|upright|pull|+
Cuban Press (Barbell)|Barbell|cuff|er|!+
Shrug (Kettlebell)|Kettlebell|shrug|free|+
Shrug (Trap Bar)|Barbell|shrug|free|+
Shrug (Seated, Dumbbell)|Dumbbell|shrug|free|+
Shrug (Band)|Band|shrug|free|+
Behind-the-Back Shrug (Barbell)|Barbell|shrug|free|+
30-Degree Shrug (Cable)|Cable|shrug|guided|+
Rotator Cuff External Rotation (Band)|Band|cuff|er|+
Rotator Cuff Internal Rotation (Band)|Band|cuff|ir|!+
Halo (Dumbbell)|Dumbbell|mob-shoulder|loaded|+
Halo (Kettlebell)|Kettlebell|mob-shoulder|loaded|+
Landmine Press (Single Arm)|Barbell|ohp|landmine|+
Overhead Hold (Barbell)|Duration|ohp|hold|!+
Side-On Shoulder Press (Single Arm, Smith Machine)|Smith machine|ohp|seated|+
Broomstick Shoulder Circles|Reps only|mob-shoulder|drill|+
Shoulder Dislocates (Band)|Band|mob-shoulder|drill|+
Arm Circles|Reps only|mob-shoulder|drill|+
Plate Pinch|Duration|grip|pinch|+
Close-Grip Bicep Curl (Barbell)|Barbell|curl|standard|+
Wide-Grip Bicep Curl (Barbell)|Barbell|curl|standard|+
Bicep Curl (Single Arm, Dumbbell)|Dumbbell|curl|standard|+
Hammer Curl (Single Arm, Dumbbell)|Dumbbell|hammer|neutral|+
Bicep Curl (Kettlebell)|Kettlebell|curl|standard|+
Goblet Curl (Kettlebell)|Kettlebell|hammer|neutral|+
Bicep Curl (Backpack)|Reps only|curl|standard|+
Bicep Curl (Band)|Band|curl|standard|+
Reverse Preacher Curl (EZ Bar)|Barbell|hammer|reverse|+
Hammer Preacher Curl (Dumbbell)|Dumbbell|hammer|neutral|+
Incline Bench Preacher Curl (Single Arm, Dumbbell)|Dumbbell|curl|preacher|+
Towel Curl Hold|Duration|curl|standard|!+
Cross-Body Triceps Extension (Cable)|Cable|pushdown|single|+
Overhead Triceps Extension (Straight Bar, Cable)|Cable|tri-overhead|cable|+
Overhead Triceps Press (Cable)|Cable|tri-overhead|cable|+
Overhead Triceps Extension (Single Arm, Cable)|Cable|tri-overhead|cable|+
Triceps Kickback (Band)|Band|kickback|kickback|+
Wrist Curl Lowering (Dumbbell)|Dumbbell|wrist-flex|curl|!+
Reverse Wrist Curl Lowering (Dumbbell)|Dumbbell|wrist-ext|curl|!+
Wrist Curl (Cable)|Cable|wrist-flex|curl|+
Forearm Rotation (Dumbbell)|Dumbbell|wrist-ext|rotate|!+
Wrist Roller|Reps only|wrist-ext|roller|+
Yates Row (Barbell)|Barbell|row|bent|+
Rear Delt Row (Barbell)|Barbell|rear|row|+
Bent Over Row (Kettlebell)|Kettlebell|row|bent|+
Bent Over Row (Backpack)|Reps only|row|bent|+
Row (Band)|Band|row|seated|+
Gorilla Row (Kettlebell)|Kettlebell|row|bent|+
One-Arm Row (Kettlebell)|Kettlebell|row|single|+
Landmine Row (Single Arm)|Barbell|row|single|+
Chest-Supported Row (Elbows In, Dumbbell)|Dumbbell|row|supported|+
Seal Row (Barbell)|Barbell|row|supported|+
Seal Row (Cambered Bar)|Barbell|row|supported|+
Towel Doorframe Row|Bodyweight|row|bodyweight|+
Renegade Row (Kettlebell)|Kettlebell|row|single|!+
Seated Row (Straight Bar, Cable)|Cable|row|seated|+
Supinating Row (Cable)|Cable|row|seated|+
Seated Row (Single Arm Underhand, Cable)|Cable|row|single|+
Seated Row (Single Arm Neutral, Cable)|Cable|row|single|+
Rear Delt Row (Single Arm, Cable)|Cable|rear|row|+
Bench-Supported High Row (Single Arm, Cable)|Cable|vpull|highrow|+
High Row (Single Arm, Plate-loaded)|Plate-loaded|vpull|highrow|+
Iso-Lateral Row (Plate-loaded)|Plate-loaded|row|supported|+
Iso-Lateral Row (Single Arm, Plate-loaded)|Plate-loaded|row|supported|+
Seated Row (Underhand, Machine)|Machine|row|supported|+
Face Pull (Bar, Cable)|Cable|rear|facepull|+
Face Pull (Kneeling, Cable)|Cable|rear|facepull|+
Face Pull (Seated, Cable)|Cable|rear|facepull|+
Face Pull (Band)|Band|rear|facepull|+
Assisted Pull Up (Band)|Band|vpull|wide|+
Assisted Pull Up (Foot)|Bodyweight|vpull|wide|+
L-Sit Pull Up|Bodyweight|vpull|wide|!+
Scapular Pull Up|Bodyweight|vpull|wide|!+
Towel Hang|Duration|grip|hang|+
Muscle Up|Bodyweight|vpull|wide|!+
Lat Pulldown (Seated, Band)|Band|vpull|wide|+
Lat Pulldown (Kneeling, Band)|Band|vpull|wide|+
Sit Up (Dumbbell)|Dumbbell|crunch|loaded|+
Press Sit Up (Barbell)|Barbell|crunch|loaded|!+
Dead Bug (Dumbbell)|Dumbbell|anti-ext|moving|+
Decline Crunch (Dumbbell)|Dumbbell|crunch|loaded|+
RKC Plank|Duration|anti-ext|hold|+
Body Saw|Reps only|anti-ext|rollout|+
Plank (On Hands)|Duration|anti-ext|hold|+
Bear Crawl|Duration|anti-ext|moving|+
Side Plank (Dumbbell)|Duration|side|hold|+
Side Plank Lateral Raise (Dumbbell)|Dumbbell|side|hold|!+
Knee Raise (Dip Bars)|Reps only|leg-raise|hanging|+
Straight Leg Raise (Weighted, Dip Bars)|Dumbbell|leg-raise|hanging|!+
L-Sit Hold|Duration|leg-raise|hanging|!+
Captain's Chair Knee Raise|Reps only|leg-raise|hanging|+
High-to-Low Cable Chop|Cable|rotation|loaded|+
Low-to-High Cable Chop|Cable|rotation|loaded|+
Woodchop (Band)|Band|rotation|loaded|+
Pallof Press (Band)|Band|rotation|anti|+
Side Bend (Cable)|Cable|side|bend|+
Hang Power Clean (Barbell)|Barbell|olympic|clean|!+
Hang Clean (Barbell)|Barbell|olympic|clean|!+
Clean and Press (Barbell)|Barbell|olympic|clean|!+
Clean and Jerk (Barbell)|Barbell|olympic|clean|!+
Push Jerk (Barbell)|Barbell|ohp|power|!+
Split Jerk (Barbell)|Barbell|ohp|power|!+
Snatch (Barbell)|Barbell|olympic|snatch|!+
Power Snatch (Barbell)|Barbell|olympic|snatch|!+
Hang Snatch (Barbell)|Barbell|olympic|snatch|!+
Muscle Snatch (Barbell)|Barbell|olympic|snatch|!+
Snatch Pull (Barbell)|Barbell|olympic|snatch|!+
Snatch-Grip High Pull (Barbell)|Barbell|olympic|snatch|!+
Snatch (Single Arm, Dumbbell)|Dumbbell|olympic|snatch|!+
Clean and Press (Single Arm, Dumbbell)|Dumbbell|olympic|clean|!+
Double Clean and Press (Kettlebell)|Kettlebell|olympic|clean|!+
Squat Thrust|Reps only|conditioning|burpee|+
Devil Press (Dumbbell)|Dumbbell|conditioning|loaded|!+
Man Maker (Dumbbell)|Dumbbell|conditioning|loaded|!+
Turkish Get-Up (Dumbbell)|Dumbbell|getup|getup|!+
Windmill (Dumbbell)|Dumbbell|getup|windmill|!+
Windmill (Kettlebell)|Kettlebell|getup|windmill|!+
Wall Ball|Reps only|complex|thruster|+
Medicine Ball Throw|Reps only|plyo-push|jump|+
Vertical Jump|Reps only|plyo|jump|+
Jump Squat|Reps only|plyo|jump|+
Pogo Hop|Reps only|plyo|hop|+
Tuck Jump|Reps only|plyo|jump|+
Snap Down Landing|Reps only|plyo|land|+
Jumping Jack|Reps only|conditioning|easy|+
Box Jump|Reps only|plyo|jump|+
Broad Jump|Reps only|plyo|jump|+
Single Leg Hop|Reps only|plyo|hop|+
Timed Side Hop|Duration|plyo|hop|!+
Skater Bound|Reps only|plyo|bound|+
Two-to-One Leg Landing|Reps only|plyo|land|+
Row (Suspension)|Suspension|row|bodyweight|+
Bicep Curl (Suspension)|Suspension|curl|standard|+
Reverse Curl (Suspension)|Suspension|hammer|reverse|+
Face Pull (Suspension)|Suspension|rear|facepull|+
Y Raise (Suspension)|Suspension|rear|fly|+
T Fly (Suspension)|Suspension|rear|fly|+
I Raise (Suspension)|Suspension|rear|fly|+
W Fly (Suspension)|Suspension|rear|fly|+
Shoulder Scarecrow (Suspension)|Suspension|cuff|er|+
Row (Single Arm, Suspension)|Suspension|row|single|+
Bicep Curl (Single Arm, Suspension)|Suspension|curl|standard|!+
Power Pull (Suspension)|Suspension|row|single|!+
Inverted Row (Suspension)|Suspension|row|bodyweight|+
Inverted Bicep Curl (Suspension)|Suspension|curl|standard|!+
Squat (Suspension)|Suspension|squat|bodyweight|+
Squat to Row (Suspension)|Suspension|squat|bodyweight|!+
Assisted Hip Hinge (Suspension)|Suspension|hinge-ham|bodyweight|h+
Assisted Jump Squat (Suspension)|Suspension|plyo|jump|+
Assisted Lateral Lunge (Suspension)|Suspension|lunge|side|+
Assisted Reverse Lunge (Suspension)|Suspension|lunge|reverse|+
Assisted Single-Leg Squat (Suspension)|Suspension|lunge|single|+
Assisted Single-Leg Hinge (Suspension)|Suspension|hinge-ham|single|h+
Crossing Balance Lunge (Suspension)|Suspension|lunge|reverse|+
Resisted Rotation (Suspension)|Suspension|rotation|loaded|+
Chest Press (Suspension)|Suspension|press-flat|pushup|+
Chest Fly (Suspension)|Suspension|fly|flat|!+
Split Fly (Suspension)|Suspension|fly|flat|!+
Chest Press (Single Leg, Suspension)|Suspension|press-flat|pushup|+
Clock Press (Suspension)|Suspension|press-flat|pushup|!+
Triceps Extension (Standing, Suspension)|Suspension|tri-overhead|free|+
Triceps Extension (Kneeling, Suspension)|Suspension|tri-overhead|free|+
Kneeling Rollout (Suspension)|Suspension|anti-ext|rollout|+
Chest Press (Single Arm, Suspension)|Suspension|press-flat|pushup|!+
Chest Stretch (Suspension)|Duration|mob-shoulder|stretch|+
High Plank (Suspension)|Duration|anti-ext|hold|+
Feet-Elevated Push Up (Suspension)|Suspension|press-incline|pushup|+
Knee Tuck (Suspension)|Suspension|leg-raise|tuck|+
Pike (Suspension)|Suspension|leg-raise|tuck|+
Atomic Push Up (Suspension)|Suspension|leg-raise|tuck|!+
Mountain Climber (Suspension)|Suspension|anti-ext|moving|+
Body Saw (Suspension)|Suspension|anti-ext|rollout|+
Inverted Shoulder Press (Suspension)|Suspension|ohp|bodyweight|!+
Hamstring Curl (Suspension)|Suspension|leg-curl|slide|!+
Hip Press (Suspension)|Suspension|hinge-glute|bodyweight|h+
Hamstring Stretch (Suspension)|Duration|mob-hip|stretch|+
Lunge (Suspension)|Suspension|lunge|split|+
Sprinter Start (Suspension)|Suspension|lunge|reverse|!+
Half-Kneeling Hip Flexor Stretch (Suspension)|Duration|mob-hip|stretch|+
Side Plank (Suspension)|Duration|side|hold|+
Burpee (Suspension)|Suspension|conditioning|burpee|!+
90/90 Hip Switch|Reps only|mob-hip|drill|+
Pilates Mermaid|Reps only|mob-spine|drill|+
Knee Bend and Straighten|Reps only|mob-knee|drill|+
Lying Overhead Reach Test|Reps only|mob-shoulder|drill|!+
Abdominal Stretch 4|Duration|mob-spine|stretch|+
Thomas Test (Hip Flexors)|Duration|mob-hip|stretch|!+
Upper-Back Extension on Foam Roller|Reps only|mob-spine|drill|+
Open Book Rotation|Reps only|mob-spine|drill|+
Cat Camel|Reps only|mob-spine|drill|+
Quadruped Thoracic Rotation|Reps only|mob-spine|drill|+
Frog Rock Back|Reps only|mob-hip|drill|+
Prone Press Up (Cobra)|Reps only|mob-spine|drill|+
Abdominal Stretch 1|Duration|mob-spine|stretch|+
Abdominal Stretch 3|Duration|mob-spine|stretch|+
Abdominal Stretch 2|Duration|mob-spine|stretch|+
Half-Kneeling Hip Flexor Rock|Reps only|mob-hip|drill|+
Ankle Mobilization (Band)|Band|mob-ankle|drill|+
Knee-to-Wall Ankle Bend|Reps only|mob-ankle|drill|+
Groin Stretch|Duration|mob-hip|stretch|+
Leg Swings|Reps only|mob-hip|drill|+
Single Leg Balance|Duration|balance|hold|+
Single Leg Balance Reach|Reps only|balance|reach|+
Walking Knee Hug|Reps only|mob-hip|drill|+
Wall Shoulder Stretch|Duration|mob-shoulder|stretch|+
Spiderman Stretch|Reps only|mob-hip|drill|+
World's Greatest Stretch|Reps only|mob-hip|drill|+
Ankle Circles|Reps only|mob-ankle|drill|+
Chin Tuck|Reps only|neck|drill|+
Side Neck Hold|Duration|neck|hold|+
Seated Pelvic Tilt|Reps only|mob-spine|drill|+
Shoulder Rolls|Reps only|mob-shoulder|drill|+
Seated Chest Opener|Reps only|mob-shoulder|drill|+
Wrist Extensor Stretch|Duration|mob-wrist|stretch|+
Wrist Flexor Stretch|Duration|mob-wrist|stretch|+
Seated Hip Rotation|Reps only|mob-hip|drill|+
Neck Curl|Reps only|neck|curl|+
Neck Extension|Reps only|neck|curl|+
Heel and Toe Walk|Duration|mob-ankle|drill|+
Tempo Run|Cardio|cardio-run|outdoor|!+
Running Intervals|Cardio|cardio-run|outdoor|!+
Cooldown Jog|Cardio|cardio-run|outdoor|!+
Hill Repeats|Cardio|cardio-run|outdoor|!+
Trail Run|Cardio|cardio-run|outdoor|+
High Knees|Duration|conditioning|easy|+
Bounding|Reps only|plyo|bound|+
Hiking|Cardio|cardio-walk|outdoor|+
Single Leg Bound|Reps only|plyo|bound|+
Lunge Sprint|Reps only|plyo|bound|+
Cycling Warm-up|Cardio|cardio-cycle|indoor|!+
Cycling Cooldown|Cardio|cardio-cycle|indoor|!+
Cycling Intervals|Cardio|cardio-cycle|indoor|!+
Cycling Sprint|Cardio|cardio-cycle|indoor|!+
Arc Trainer|Cardio|cardio-full|elliptical|+
VersaClimber|Cardio|cardio-full|climb|+
Rowing Intervals|Cardio|cardio-full|row|!+
Rowing Sprint|Cardio|cardio-full|row|!+
Battle Ropes|Duration|conditioning|ropes|+
Sled Push and Pull|Plate-loaded|conditioning|sled|+
Sled Pull|Plate-loaded|conditioning|sled|+
Shadow Boxing|Cardio|cardio-full|box|+
Swim Intervals|Cardio|cardio-full|swim|!+
Swim Pull Drill|Cardio|cardio-full|swim|!+
Swim Kick Drill|Cardio|cardio-full|swim|!+
Backstroke Swim|Cardio|cardio-full|swim|!+
Breaststroke Swim|Cardio|cardio-full|swim|!+
Butterfly Swim|Cardio|cardio-full|swim|!+`;

  // Pattern label, variant labels, and related patterns: [score 0-100, what still matches].
  const P = {
    'press-flat': { label: 'flat chest press', v: { bar: 'barbell press', db: 'dumbbell press', machine: 'machine press', cable: 'cable press', partial: 'floor press (shorter range)', pushup: 'push-up', 'pushup-easy': 'easier push-up' },
      rel: { 'press-incline': [74, 'Still a chest press, set at an incline, so more upper chest and front delts'], 'press-decline': [70, 'Still a chest press, at a decline, so more lower chest'], 'tri-press': [55, 'A pressing move with more triceps'] } },
    'press-incline': { label: 'incline chest press', v: { bar: 'barbell press', db: 'dumbbell press', machine: 'machine press', landmine: 'landmine press', pushup: 'feet-up push-up' },
      rel: { 'press-flat': [74, 'Still a chest press, flat instead of incline, so a little less upper chest'], ohp: [50, 'An upward press, mostly shoulders'] } },
    'press-decline': { label: 'decline / lower chest press', v: { bar: 'barbell press', db: 'dumbbell press', machine: 'machine press', dip: 'dip' },
      rel: { 'press-flat': [76, 'Still a chest press, flat instead of decline'], 'tri-dip': [62, 'A dip with a more upright body, so more triceps'] } },
    fly: { label: 'chest fly', v: { flat: 'flat fly', incline: 'low-to-high / incline fly', squeeze: 'squeeze press', decline: 'high-to-low / decline fly' },
      rel: { 'press-flat': [52, 'Still trains the chest, but as a press, not a fly'] } },
    pullover: { label: 'straight-arm lat move (pullover)', v: { free: 'free-weight pullover', guided: 'cable or machine pullover' },
      rel: { vpull: [58, 'Lats again, but with a bent-arm pull'] } },
    vpull: { label: 'vertical pull for the lats', v: { wide: 'wide overhand grip', neutral: 'close or neutral grip', under: 'underhand grip (more biceps)', single: 'one arm at a time', highrow: 'high row (between a pulldown and a row)' },
      rel: { row: [58, 'Back again, but a horizontal row (more mid-back)'], pullover: [52, 'Lats again, straight arms'] } },
    row: { label: 'row for the mid-back', v: { seated: 'seated cable row', 'seated-wide': 'wide-grip seated row', single: 'one arm at a time', supported: 'chest or seat supported row (no lower-back load)', bent: 'bent-over row (lower back holds you)', bodyweight: 'bodyweight row' },
      rel: { vpull: [60, 'Back again, but a vertical pull (more lats)'], rear: [50, 'Upper back again, rear delt focus'] } },
    shrug: { label: 'shrug for the upper traps', v: { guided: 'machine, cable or Smith shrug', free: 'free-weight shrug' }, rel: { carry: [45, 'Traps and grip under load'] } },
    carry: { label: 'loaded carry', v: { carry: 'carry', side: 'one-sided carry (more core)' }, rel: { shrug: [55, 'Holds a heavy load in the hands for the traps and grip, standing still instead of walking'] } },
    grip: { label: 'grip hold', v: { hang: 'hang', pinch: 'plate pinch' }, rel: { carry: [55, 'Grip under load, walking'], 'wrist-flex': [45, 'Forearm flexors'] } },
    'hinge-full': { label: 'deadlift', hinge: 'No hinge (your plan skips them): this works the hips and legs with your back supported or upright',
      rel: { squat: [72, ''], legpress: [70, ''], 'leg-curl': [66, ''] } },
    'hinge-ham': { label: 'hamstring hinge', hinge: 'No hinge (your plan skips them): a leg curl trains the hamstrings without loading your lower back',
      rel: { 'leg-curl': [80, ''] } },
    'hinge-back': { label: 'back extension', hinge: 'No back extension (your plan skips them): this trains the muscles along the spine by bracing, with no load on it',
      rel: { 'anti-ext': [64, ''] } },
    'hinge-glute': { label: 'hip thrust / bridge', hinge: 'No hip thrust or bridge (your plan skips them): this still trains the glutes',
      rel: { 'kickback-glute': [78, ''], abduction: [64, ''], lunge: [62, ''] } },
    ohp: { label: 'overhead press', v: { standing: 'standing press', seated: 'seated press (back supported)', landmine: 'landmine press (angled, kinder on shoulders)', power: 'push press (uses the legs)', bodyweight: 'pike push-up', floor: 'seated or lying on the floor, no leg drive', hold: 'overhead hold' },
      rel: { 'press-incline': [50, 'A press with more chest'], front: [48, 'Front delts only, no press'] } },
    lateral: { label: 'lateral raise for the side delts', v: { raise: 'lateral raise', y: 'Y raise' },
      rel: { upright: [62, 'Side delts again, as a pull to the chest (keep the elbows below the shoulders)'] } },
    upright: { label: 'upright row', v: { pull: 'upright row' }, rel: { lateral: [72, 'Side delts again, as a raise (less wrist and shoulder strain)'] } },
    front: { label: 'front raise', v: { raise: 'front raise' }, rel: { ohp: [55, 'Front delts again, as a press'] } },
    rear: { label: 'rear delt move', v: { fly: 'reverse fly', facepull: 'face pull (adds external rotation)', row: 'wide-elbow row' },
      rel: { cuff: [45, 'Shoulder external rotation only'] } },
    cuff: { label: 'rotator cuff external rotation', v: { er: 'external rotation', ir: 'internal rotation' }, rel: { rear: [60, 'Rear shoulder again; the face pull also rotates the arm outward'] } },
    curl: { label: 'biceps curl', v: { standard: 'standard curl', drag: 'drag curl', stretch: 'arm behind the body (biceps stretched)', preacher: 'arm in front (preacher style)' },
      rel: { hammer: [60, 'Still a curl, neutral or overhand grip, so more brachialis and forearm'] } },
    hammer: { label: 'hammer / reverse curl', v: { neutral: 'neutral grip', reverse: 'overhand grip' },
      rel: { curl: [58, 'Still a curl, palms up, so more biceps'] } },
    'wrist-flex': { label: 'wrist curl', v: { curl: 'wrist curl' }, rel: { 'wrist-ext': [40, 'The opposite forearm muscles'] } },
    'wrist-ext': { label: 'reverse wrist curl', v: { curl: 'reverse wrist curl', roller: 'wrist roller', rotate: 'forearm rotation' }, rel: { hammer: [50, 'Forearm extensors work in a reverse curl too'] } },
    'tri-press': { label: 'close-grip press for the triceps', v: { bar: 'bar press', pushup: 'close push-up' },
      rel: { 'tri-dip': [70, 'Another compound triceps press'], 'press-flat': [52, 'A press with more chest'] } },
    'tri-dip': { label: 'triceps dip', v: { bodyweight: 'bodyweight dip', machine: 'machine dip', hold: 'top hold' },
      rel: { 'tri-press': [70, 'Another compound triceps press'], pushdown: [62, 'Triceps again, isolated'] } },
    pushdown: { label: 'triceps pushdown', v: { bar: 'bar pushdown', rope: 'rope pushdown', single: 'one arm at a time' },
      rel: { kickback: [66, 'Triceps again, arm by the side'], 'tri-lying': [60, 'Triceps again, arm angled up (more long head)'], 'tri-overhead': [58, 'Triceps again, arm overhead (more long head)'] } },
    kickback: { label: 'triceps kickback', v: { kickback: 'kickback' }, rel: { pushdown: [72, 'Triceps again, arm by the side, steadier to load'] } },
    'tri-overhead': { label: 'overhead triceps extension', v: { cable: 'cable', free: 'free weight', machine: 'machine' },
      rel: { 'tri-lying': [76, 'Triceps with the arm angled up, also stretches the long head'], pushdown: [58, 'Triceps again, arm by the side (less stretch)'] } },
    'tri-lying': { label: 'lying triceps extension (skull crusher)', v: { free: 'free weight', cable: 'cable' },
      rel: { 'tri-overhead': [76, 'Triceps with the arm overhead, even more long-head stretch'], pushdown: [60, 'Triceps again, arm by the side'] } },
    squat: { label: 'squat', v: { bar: 'barbell back squat', guided: 'Smith squat', front: 'front-loaded squat', overhead: 'overhead squat', machine: 'machine squat (back supported)', belt: 'belt squat (no load on the spine)', goblet: 'goblet / dumbbell squat', sumo: 'wide-stance squat (more inner thigh)', bodyweight: 'bodyweight squat', hold: 'isometric hold' },
      rel: { legpress: [76, 'Same knee and hip action, back fully supported'], lunge: [58, 'Legs one at a time'] } },
    legpress: { label: 'leg press', v: { both: 'both legs', single: 'one leg' },
      rel: { squat: [74, 'Same knee and hip action, standing'], lunge: [55, 'Legs one at a time'] } },
    lunge: { label: 'split squat / lunge', v: { split: 'split squat (feet stay put)', reverse: 'reverse lunge', forward: 'forward or walking lunge', step: 'step-up', side: 'side lunge (more inner thigh)', single: 'single-leg squat' },
      rel: { legpress: [58, 'Legs again, both together and supported'], squat: [56, 'Legs again, both together'] } },
    'knee-ext': { label: 'leg extension for the quads', v: { machine: 'both legs', single: 'one leg', bodyweight: 'sissy squat' }, rel: { squat: [45, 'Quads in a compound move'] } },
    'leg-curl': { label: 'leg curl for the hamstrings', v: { lying: 'lying curl', seated: 'seated curl (hips bent, hamstrings more stretched)', standing: 'standing one-leg curl', slide: 'floor curl with sliders, ball or straps' }, rel: {} },
    'kickback-glute': { label: 'glute kickback', v: { kick: 'kickback' }, rel: { abduction: [58, 'Glutes again, pushing the knee out'], lunge: [55, 'Glutes in a step-up or lunge'] } },
    abduction: { label: 'hip abduction', v: { out: 'abduction' }, rel: { 'kickback-glute': [58, 'Glutes again, kicking back'] } },
    adduction: { label: 'hip adduction', v: { in: 'adduction', hold: 'side plank hold' }, rel: { squat: [40, 'Wide-stance squats use the inner thigh'] } },
    calf: { label: 'calf raise', v: { straight: 'straight-knee raise', bent: 'bent-knee seated raise (mostly soleus)' }, rel: {} },
    crunch: { label: 'crunch (spine flexion)', v: { loaded: 'weighted', bodyweight: 'bodyweight' }, rel: { 'leg-raise': [64, 'Abs again, curling the hips up instead of the chest'] } },
    'leg-raise': { label: 'leg / knee raise', v: { hanging: 'hanging', lying: 'lying on the floor', tuck: 'knee tuck or pike in straps' }, rel: { crunch: [62, 'Abs again, curling the chest down'] } },
    'anti-ext': { label: 'core bracing (anti-extension)', v: { hold: 'hold', moving: 'moving limbs', rollout: 'rollout', backstab: 'back-side bracing' }, rel: { side: [50, 'Bracing again, side on'] } },
    rotation: { label: 'rotation / anti-rotation for the obliques', v: { twist: 'twist', loaded: 'loaded rotation', anti: 'resist the twist' }, rel: { side: [62, 'Obliques again, side bending or holding'] } },
    side: { label: 'side bend / side hold for the obliques', v: { hold: 'hold', bend: 'side bend' }, rel: { rotation: [62, 'Obliques again, rotating'] } },
    'cardio-walk': { label: 'low-impact walking cardio', v: { indoor: 'treadmill', outdoor: 'outdoors', stairs: 'stairs' }, rel: { 'cardio-cycle': [70, 'Steady cardio, seated, no impact'], 'cardio-full': [66, 'Steady cardio, arms and legs'] } },
    'cardio-run': { label: 'running cardio', v: { indoor: 'treadmill', outdoor: 'outdoors', rope: 'jump rope' }, rel: { 'cardio-full': [66, 'Hard cardio, low impact'], 'cardio-cycle': [64, 'Hard cardio, no impact'] } },
    'cardio-cycle': { label: 'cycling cardio', v: { indoor: 'indoor bike', outdoor: 'outdoors', arms: 'with arms (air bike)' }, rel: { 'cardio-full': [68, 'Steady cardio, arms and legs'], 'cardio-walk': [64, 'Steady cardio, on your feet'] } },
    'cardio-full': { label: 'whole-body cardio machine', v: { row: 'rowing', ski: 'ski erg', elliptical: 'elliptical', swim: 'swimming', climb: 'climbing machine', box: 'shadow boxing' }, rel: { 'cardio-cycle': [68, 'Steady cardio, legs only'], 'cardio-walk': [62, 'Steady cardio, on your feet'] } },
    conditioning: { label: 'bodyweight conditioning', v: { burpee: 'burpee', easy: 'easy pace, on the spot', loaded: 'with weights', ropes: 'battle ropes', sled: 'sled work' }, rel: { 'anti-ext': [40, ''] } },
    complex: { label: 'squat-to-press complex', v: { thruster: 'thruster' }, rel: { squat: [50, 'Only the squat half'], ohp: [45, 'Only the press half'] } },
    olympic: { label: 'Olympic lift', v: { clean: 'clean', snatch: 'snatch' }, rel: {} },
    getup: { label: 'get-up or windmill', v: { getup: 'get-up', windmill: 'windmill' }, rel: {} },
    tib: { label: 'shin raise', v: { raise: 'toes-up raise' }, rel: {} },
    plyo: { label: 'jump', v: { jump: 'two-leg jump', hop: 'small quick hops', land: 'landing practice', bound: 'side or forward bounds' }, rel: {} },
    'plyo-push': { label: 'explosive push', v: { jump: 'explosive push' }, rel: { 'press-flat': [58, 'The same push without leaving the floor'] } },
    balance: { label: 'one-leg balance', v: { hold: 'hold', reach: 'with a reach' }, rel: { 'mob-ankle': [66, 'Ankle control again'] } },
    neck: { label: 'neck exercise', v: { curl: 'neck curl or extension', drill: 'chin tuck', hold: 'hold' }, rel: {} },
    'mob-hip': { label: 'hip mobility move', v: { drill: 'moving drill', stretch: 'held stretch' }, rel: {} },
    'mob-spine': { label: 'back and trunk mobility move', v: { drill: 'moving drill', stretch: 'held stretch' }, rel: {} },
    'mob-shoulder': { label: 'shoulder mobility move', v: { drill: 'moving drill', stretch: 'held stretch', loaded: 'halo with a weight' }, rel: {} },
    'mob-ankle': { label: 'ankle mobility move', v: { drill: 'moving drill' }, rel: { balance: [62, 'Ankle control again, standing on one leg'] } },
    'mob-knee': { label: 'knee mobility move', v: { drill: 'moving drill' }, rel: { 'mob-hip': [62, 'Leg mobility again, more at the hip'] } },
    'mob-wrist': { label: 'wrist stretch', v: { stretch: 'held stretch' }, rel: {} }
  };

  // Hand-pinned first picks for Aziz's plan lifts, from the "Exercise swaps for avoided lifts"
  // reference (Oct 25) that ExerciseSwap.SWAPS was built from. They rank first, in this order; they still have to pass the pattern check.
  const PINS = {
    'Bench Press (Barbell)': ['Bench Press (Smith Machine)', 'Chest Press (Machine)', 'Bench Press (Dumbbell)'],
    'Incline Bench Press (Dumbbell)': ['Incline Bench Press (Smith Machine)', 'Incline Chest Press (Machine)', 'Incline Bench Press (Barbell)'],
    'Gundam Chest Press (Machine)': ['Chest Press (Machine)', 'Bench Press (Dumbbell)', 'Bench Press (Smith Machine)'],
    'Cable Crossover': ['Pec Deck (Machine)', 'Chest Fly (Cable)', 'Chest Fly (Dumbbell)'],
    'Seated Overhead Press (Dumbbell)': ['Shoulder Press (Machine)', 'Seated Overhead Press (Smith Machine)', 'Arnold Press (Dumbbell)'],
    'Lateral Raise (Cable)': ['Lateral Raise (Dumbbell)', 'Lateral Raise (Machine)', 'Standing Lateral Raise (Machine)'],
    'Lateral Raise (Dumbbell)': ['Lateral Raise (Cable)', 'Lateral Raise (Machine)', 'Standing Lateral Raise (Machine)'],
    'Standing Lateral Raise (Machine)': ['Lateral Raise (Machine)', 'Lateral Raise (Cable)', 'Lateral Raise (Dumbbell)'],
    'Reverse Fly (Machine)': ['Reverse Fly (Cable)', 'Reverse Fly (Incline, Dumbbell)', 'Face Pull (Cable)'],
    'Triceps Extension (Cable)': ['Overhead Triceps Extension (Dumbbell)', 'Overhead Triceps Extension (EZ Bar)', 'Skull Crusher (EZ Bar)'],
    'Triceps Pushdown (Straight Bar)': ['Triceps Pushdown (V-Bar)', 'Triceps Rope Pushdown (Cable)', 'Single-Arm Pushdown (Cable)'],
    'Triceps Rope Pushdown (Cable)': ['Triceps Pushdown (Straight Bar)', 'Single-Arm Pushdown (Cable)', 'Triceps Pushdown (V-Bar)'],
    'Lat Pulldown - Wide Grip (Cable)': ['Assisted Pull Up (Machine)', 'Lat Pulldown (Machine)', 'Lat Pulldown - Close Grip (Cable)'],
    'Lat Pulldown - Single Arm (Cable)': ['Iso-Lateral High Row (Plate-loaded)', 'Lat Pulldown (Machine)', 'Lat Pulldown - Close Grip (Cable)'],
    'Seated Row (Cable)': ['Iso-Lateral Low Row (Plate-loaded)', 'Chest-Supported Row (Machine)', 'Seated Row (Machine)'],
    'T-Bar Row': ['Chest-Supported T-Bar Row (Machine)', 'Chest-Supported Row (Dumbbell)', 'Chest-Supported Row (Machine)'],
    'Iso-Lateral Low Row (Plate-loaded)': ['Seated Row (Cable)', 'Chest-Supported Row (Machine)', 'Seated Row (Machine)'],
    'Shrug (Machine)': ['Shrug (Dumbbell)', 'Shrug (Barbell)', 'Shrug (Smith Machine)'],
    'Bicep Curl (Dumbbell)': ['Bicep Curl (Cable)', 'Standing Bicep Curl (Cable)', 'Bicep Curl (EZ Bar)'],
    'Seated Bicep Curl (Machine)': ['Preacher Curl (Machine)', 'Preacher Curl (EZ Bar)', 'Preacher Curl (Dumbbell)'],
    'Hack Squat (Machine)': ['Pendulum Squat (Machine)', 'Squat (Machine)', 'Leg Press (Machine)'],
    'Squat (Smith Machine)': ['Hack Squat (Machine)', 'Leg Press (Machine)', 'Belt Squat (Machine)'],
    'Leg Extension (Machine)': ['Single Leg Extension (Machine)', 'Sissy Squat'],
    'Lying Leg Curl (Machine)': ['Seated Leg Curl (Machine)', 'Lying Leg Curl (Single Leg)', 'Standing Leg Curl (Machine)'],
    'Hip Adductor (Machine)': ['Hip Adduction (Cable)', 'Copenhagen Plank'],
    'Hip Abductor (Machine)': ['Hip Abduction (Cable)'],
    'Standing Calf Raise (Machine)': ['Calf Press (Leg Press)', 'Calf Raise (Smith Machine)', 'Donkey Calf Raise (Machine)'],
    'Calf Press (Leg Press)': ['Standing Calf Raise (Machine)', 'Calf Raise (Smith Machine)', 'Calf Raise (Hack Squat)'],
    'Seated Abs (Machine)': ['Cable Crunch', 'Decline Crunch', 'Crunch']
  };
  // Hinges are only ever replaced, never suggested. Seated leg curls first for the hamstring hinges
  // (hips bent = hamstrings trained long, Maeo et al. 2021); bracing drills for back extensions.
  const HAM = ['Seated Leg Curl (Machine)', 'Lying Leg Curl (Machine)', 'Standing Leg Curl (Machine)'];
  const BACK = ['Bird Dog', 'Dead Bug', 'Plank'];
  const GLUTE = ['Glute Kickback (Machine)', 'Glute Kickback (Cable)', 'Hip Abductor (Machine)'];
  const LEGS = ['Belt Squat (Machine)', 'Leg Press (Machine)', 'Hack Squat (Machine)'];
  SRC.trim().split('\n').forEach(line => { const [n, , p] = line.split('|');
    if (p === 'hinge-ham') PINS[n] = HAM; else if (p === 'hinge-back') PINS[n] = BACK; else if (p === 'hinge-glute') PINS[n] = GLUTE; else if (p === 'hinge-full') PINS[n] = LEGS; });

  // What a switch of equipment means for the person, said once per suggestion.
  const EQ_SAY = {
    'Barbell': 'Barbell: both arms together and you balance the bar, so start lighter',
    'Dumbbell': 'Dumbbells: each side works on its own with more range, so use less weight per hand',
    'Kettlebell': 'Kettlebell: held in front, so start lighter',
    'Machine': 'Machine: fixed path and easy to push hard safely; machine numbers are not free-weight numbers',
    'Plate-loaded': 'Plate-loaded machine: guided path; the plates on it are not the same as bar weight',
    'Smith machine': 'Smith machine: the bar runs on rails, no balancing; the weight feels different from a free bar',
    'Cable': 'Cable: even tension through the whole rep; stack numbers differ between gyms',
    'Assisted': 'Assisted machine: the counterweight helps, so more weight makes it easier',
    'Band': 'Band: light to carry and hardest at the end of the pull; use a thicker band or more reps, there is no weight to log',
    'Suspension': 'Suspension straps: walk your feet to make it harder or easier, there is no weight to log',
    'Bodyweight': 'Bodyweight: no kit needed; add reps or a load to match the effort',
    'Reps only': 'Bodyweight: no kit needed; add reps to match the effort',
    'Duration': 'A timed hold instead of reps'
  };
  const GUIDED = { 'Machine': 1, 'Plate-loaded': 1, 'Smith machine': 1, 'Cable': 1, 'Assisted': 1 };
  const FREE = { 'Barbell': 1, 'Dumbbell': 1, 'Kettlebell': 1 };
  const BODY = { 'Band': 1, 'Suspension': 1, 'Bodyweight': 1, 'Reps only': 1, 'Duration': 1 };
  const eqGroup = e => GUIDED[e] ? 'g' : FREE[e] ? 'f' : BODY[e] ? 'b' : e;
  const MIN_SCORE = 70;
  const EQ_VARIANT = { bar: 1, db: 1, machine: 1, cable: 1, guided: 1, free: 1 };

  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const LIST = [], BY = {};
  SRC.trim().split('\n').forEach(line => {
    const [name, eq, pattern, variant, flags] = line.split('|');
    const e = { name, eq, pattern, variant, noSuggest: /!|h/.test(flags || ''), hinge: /h/.test(flags || ''), added: /\+/.test(flags || ''), single: /single|one-arm|one arm|single leg|single-leg/i.test(name) };
    LIST.push(e); BY[norm(name)] = e;
  });
  const profile = name => BY[norm(name)] || null;

  function reasonFor(src, c, rel) {
    const pat = P[src.pattern] || {}, cp = P[c.pattern] || {};
    let what;
    // Variants that only name the equipment are left to the equipment sentence.
    const say = c.variant !== src.variant && !EQ_VARIANT[c.variant] && (pat.v || {})[c.variant];
    if (rel === 'same') what = 'Same ' + pat.label + (say ? ', ' + say : '');
    else if (pat.hinge) what = pat.hinge;
    else what = ((pat.rel || {})[c.pattern] || [0, ''])[1] || ('Close match: ' + cp.label);
    let eq = '';
    if (c.pattern.indexOf('cardio') === 0) eq = rel === 'same' && !say ? 'Go by effort and time' : '';
    else if (c.eq === src.eq) eq = BODY[c.eq] ? 'Same equipment, match the effort with reps or time' : 'Same equipment, but find your own working weight';
    else eq = EQ_SAY[c.eq] || c.eq;
    return what + (eq ? '. ' + eq + '.' : '.');
  }

  // suggest(name, {exclude:[names in this session], known:[names the person has logged], hurt:fn(name)->bool,
  //                available:fn(name)->bool (optional, e.g. library check), limit})
  // -> {profile, items:[{name, eq, score, why, relation:'same'|'related', known}], gap: null | 'reason'}
  function suggest(name, o) {
    o = o || {};
    const src = profile(name), limit = o.limit || 3;
    if (!src) return { profile: null, items: [], gap: 'Mizan has no curated swaps for this exercise (it is not in the library). Pick one from the list below.' };
    const skip = new Set([norm(name)].concat((o.exclude || []).map(norm)));
    const known = new Set((o.known || []).map(norm));
    const pat = P[src.pattern] || { rel: {} }, pins = PINS[src.name] || [];
    const out = [];
    LIST.forEach(c => {
      if (skip.has(norm(c.name)) || c.noSuggest || c.hinge) return;
      if (o.available && !o.available(c.name)) return;
      let score, relation;
      if (c.pattern === src.pattern && !pat.hinge) { score = 100 + (c.variant === src.variant ? 25 : 0); relation = 'same'; }
      else if (pat.rel && pat.rel[c.pattern]) { score = pat.rel[c.pattern][0]; relation = 'related'; }
      else return;
      if (c.eq === src.eq) score += 12; else if (eqGroup(c.eq) === eqGroup(src.eq)) score += 5;
      if (c.single !== src.single) score -= 4;
      const pi = pins.indexOf(c.name); if (pi >= 0) score += 1000 - pi * 100; // reference order wins
      const isKnown = known.has(norm(c.name)); if (isKnown) score += 6;
      const hurt = !!(o.hurt && o.hurt(c.name)); // sorted last below
      if (score < MIN_SCORE) return;
      // Proven picks first; the added ones only fill what is left.
      const rank = score - (c.added && !src.added && !isKnown ? 45 : 0);
      out.push({ name: c.name, eq: c.eq, score, rank, relation, known: isKnown, added: c.added, hurt, why: reasonFor(src, c, relation) });
    });
    out.sort((a, b) => (a.hurt - b.hurt) || b.rank - a.rank || a.name.localeCompare(b.name));
    const items = out.slice(0, limit);
    let gap = null;
    if (!items.length) gap = 'No safe like-for-like swap for ' + src.name + ' in the library, so Mizan is not guessing. Pick one yourself from the list below.';
    else if (items.length < limit) gap = 'Only ' + items.length + ' close match' + (items.length === 1 ? '' : 'es') + ' in the library.';
    return { profile: src, items, gap };
  }

  // Coverage over a list of names (default: every curated exercise).
  function coverage(names) {
    return (names || LIST.map(e => e.name)).map(n => { const r = suggest(n); return { name: n, pattern: r.profile && r.profile.pattern, count: r.items.length, gap: r.gap, top: r.items.map(x => x.name) }; });
  }

  const api = { suggest, coverage, profile, list: LIST, patterns: P, pins: PINS, MIN_SCORE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ExerciseSubs = api;
})(typeof window !== 'undefined' ? window : this);
