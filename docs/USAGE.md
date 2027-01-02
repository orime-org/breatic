# Working in Breatic

**English** | [简体中文](USAGE-CN.md) · [Product overview](../README.md)

Use Breatic in a desktop browser. [Register or sign in](https://breatic.ai/login) to the hosted product, or complete the [personal and LAN guide](../self-host/LOCAL.md) for your own instance. Contributors should use the [development guide](../self-host/DEVELOPMENT.md).

## Your first project

After completing installation:

1. Open the instance in a desktop browser, register an account and finish your personal Studio setup. With email enabled you confirm the six-digit code mailed to you; with email disabled you save the recovery code shown after signing up. There is no shared default password or login bypass. On an instance that takes payments, the form also has an optional referral code field, filled in for you when you arrive through a promoter's link.
2. Create a project for the work you want to make and choose its initial Space type.
3. Use the **+** button in the project's Space bar to add a **Document** Space. Name it “Script and brief” and write the story or requirements. If you started with a Document Space, use that one.
4. Add one or more **Canvas** Spaces for your scenes or creative directions. Give each a meaningful name, then upload references or add nodes to begin working.
5. Switch between Spaces using their tabs; use the Space list to find and manage the project's other Spaces. Use chat and the canvas tools to generate and refine assets with a configured provider.
6. Share the project with permitted collaborators and choose their role: an **Editor** can change everything, a **Commenter** can see everything and write, reply to and resolve annotations, comments and sticky notes but change nothing else, and a **Viewer** can only look. Where this manual says what a Viewer cannot do, the same goes for a Commenter, apart from annotations. A Commenter or Viewer can ask the Owner for Editor access from their role tag in the top bar.

A small spinning mark at the far left of a Space tab means this browser currently knows of ongoing work in that Space, including collaborator tasks reflected in its current state. It keeps updating while another Space is shown. Hover a busy tab to see its full name and running status.

If you are joining an existing instance, use the address provided by its operator and start with account registration; you do not need to deploy another copy. Operators should complete the deployment guide's login, persistence, collaboration, upload and generation checks before inviting users.

## Working in Breatic

- **Write the plan:** in a Document Space, use headings for scenes, lists for shot descriptions and to-dos for production tasks. Select text to format it, or use the document shortcuts below.
- **Open a file into a Document:** the folder button at the top of the column on the right of the body opens a PDF, a Word file (.docx), Markdown, TXT or HTML. Headings, lists, tables, links and a Word file's pictures come in as they are, and a PDF or a TXT as paragraphs. Choose **Insert at end** or **Replace current content**; either is one undo step and everyone in the Document sees it at once. A scanned PDF has no text to read, and pictures a Markdown or HTML file points to on your computer are left out with a notice. Viewers see no button.
- **Add and arrange content:** upload references, or right-click an empty canvas area to choose a node type. Drag nodes to arrange them; drag across empty canvas to select an area.
- **Navigate the canvas:** scroll with a mouse wheel or two fingers to pan; pinch or use Ctrl+wheel to zoom. The viewport toolbar also provides zoom, fit-to-window, **Tidy up**, grid snapping and a minimap. Double-clicking empty canvas does not zoom.
- **Tidy up the canvas:** **Tidy up** in the viewport toolbar arranges the whole canvas along its connections: each set of connected nodes runs from left to right with upstream first, the sets stand one under another in the order they were, and nodes with no connection go in rows below. A group moves as a whole, and a sticky note standing on a node goes along with it. Locked nodes and nodes a collaborator is dragging stay where they are, and nothing is placed over them. The view then shows the whole canvas, and one undo puts everything back. The button is greyed out for Viewers and while there are fewer than two nodes or groups to arrange.
- **Work with selected nodes:** right-click a node or selection for available actions such as copy, duplicate, group, rename, lock/unlock, download and delete. The menu depends on the selection and your permissions; not every action applies to every node.
- **Replace a node's content:** right-click a picture, video, audio or text node, choose **Replace**, then click a node of the same kind. The node takes that node's content and keeps its name, place, connections and every `@` reference to it; its previous content stays in **History**, where you can put it back. Press Esc or **Exit** to cancel.
- **Pose people and animals:** right-click an image node and choose **Make pose image** to place people, dogs, cats and horses in a panel, start each from a ready pose, drag the head, hands, elbows, knees and feet, and set which way each faces, height and build. **Create** draws the picture into the node without using credits. Connect it to another image or video node and mention it with `@`: what the figures mean is sent to the model in words along with the picture, and hovering the mention shows those words. Opened again, the panel has the figures of the picture you last created; closing it without **Create** drops your changes.
- **Open a node's panels with a click:** click a node so that it is the only one selected (sticky notes beside it do not count) and its generation panel opens below it, with a toolbar above it holding the first five tools of its right-click **Tools** menu and **More** for the rest. Only pictures, videos and audio have a generation panel, and a node with nothing in it yet shows no toolbar; the toolbar hides while one of its tools is open. The canvas stays where it is: if part of a panel is out of view, drag the canvas. Dragging a node, drawing a box or clicking with Cmd, Ctrl or Shift held opens nothing. Two switches under **When a node is selected** at the bottom of the **Keyboard shortcuts** dialog turn each off for your account in this browser. Viewers see neither.
- **Create a node connected to a selection:** with two or more nodes or a group selected, a plus sits just outside the selection's right edge. Click it and pick a node type: the new node appears to the right, connected from every selected node (a group's members) that can connect into it. Types none of them can connect into are greyed out, and **Add to Agent** in the same menu hands the selection to the Agent. A single selected node shows a plus on each of its connection dots instead.
- **Arrange, download or insert a selection:** with two or more nodes or a group selected (a box drawn around a whole group counts as that group; sticky notes are left out), a toolbar sits above the selection. **Arrange** lines the selection up as a grid, a row or a column, or **By connections** from left to right, as one undo step; a selected group arranges its members inside it and fits itself around them, a sticky note standing on a node that moves goes along with it, and locked nodes stay where they are. **Download** saves the selected pictures, videos and audio, and the text nodes as .txt files: one file is saved as itself, several go into a zip named after the group or the Space, split into `name-2.zip` and onwards past the size limit (2 GB by default); allow multiple downloads if the browser asks. **Insert into Document** lists the Project's Document Spaces, opens the one you pick and adds the selection at the end of its body as one undo step. Viewers see no toolbar.
- **Generate and refine:** choose a model you have configured, provide a prompt and any references, and wait for the task result before continuing with the asset. Missing provider credentials or quota can prevent generation even when the application is healthy.
- **Make it with the Agent:** tell the Agent in the chat panel what you want to make. It first asks, in one questionnaire, only what it cannot know or see, such as who a character of yours is or whether there is existing work to match. Where the look is a matter of taste, it proposes two or three different takes at the lowest price settings and says what they cost; it sets up the later steps once you pick one. If a step needs material only you have, such as a photo of your product, it asks you for it before proposing. Its proposals arrive as cards that show about what a run costs: Place puts the nodes on a canvas you choose without generating, and Run places them and then generates every step in order, upstream first, even if you close the page. Nothing is placed or generated until you press one of them.
- **Give the Agent standing instructions:** the scroll icon at the top of the chat panel (**Project instructions**) opens one plain text that the Agent receives with every message in every conversation of the Project, from every member, such as the language to reply in or a style to keep. The Owner and Editors can change it; **Save** applies it from the next message on, saving an empty text removes it, and the icon carries a small dot while the Project has instructions.
- **Work with several Agents:** each conversation is an Agent with its own name, avatar, role and chat history, seen only by you. The column of avatars at the left edge of the chat panel lists your Agents in this Project; the plus at its top (**New Agent**) creates one and lets you pick its role from six templates (**General**, **Screenwriter**, **Director**, **Art director**, **Storyboard artist**, **Actor**), whose text becomes the new Agent's own copy that you can change. Click an avatar to switch to that Agent, drag it to reorder, and right-click it to edit or delete it. Editing changes the Agent's name, avatar and role; a changed role applies from its next answer on. The tag beside the name at the top of the chat shows which template the role came from.
- **See what each Agent is doing:** a small mark at the bottom right of an avatar shows it, whether the work is on this page, in another tab or on another device of yours: a spinning green circle while it works (**Working**), an orange dot while it waits for you to answer a questionnaire, a Space request or a local Agent's question (**Waiting for your reply**), and a blue dot when it finished while you were in another Agent (**New result**), which goes once you open that Agent.
- **Work with the program on your own computer:** the dialog that makes an Agent asks **Where it runs**. An **Online** Agent runs on the server and its thinking takes credits. A **Local** Agent is run by a program on your computer, such as Claude Code or Codex, so it also writes code and uses files there; its thinking uses your own account with that program, while generating, watching videos and listening to audio take credits. Local Agents are made in the desktop app, and in a browser the choice leads to its download; where the desktop app cannot be downloaded yet, the choice is greyed out. Choose the program once under **Local Agents** in the menu under your avatar on the Studio page, and every local Agent on that computer uses it. The local Agents of a Project share one **Project folder** on the computer, where they read and write freely; bring in other files with the plus sign of the message box. Claude Code and Codex are refused files outside the folder, and other programs may ask you first; on Windows the commands a program runs can still read them. What a local Agent places or edits appears in the Space at once, without a card, and it takes back its last step when you ask it to. Its avatar carries a small laptop, grey while the desktop app is not running there; messages you send meanwhile wait for it.
- **Collaborate and keep your work:** canvas changes synchronize through the collaboration service. Check that synchronization and uploads have completed before leaving; a disconnected browser or unfinished task is not proof that work has been stored. Refresh and reopen the project when verifying persistence.

## Account access

An account freeze ends old session access and the Project offers sign-in again. A text tool run in progress stops at once and is charged for what it used. Generation already started and uploads already accepted finish under their original ownership and settlement. Contact the instance operator about an account restriction.

## Arrange media in Timeline

Choose **Timeline** when creating a Project or adding a Space. Its **DEV** badge marks the editor as under development. The editor arranges videos, images, audio, text and web animation copies on tracks: the bottom track is **Main track**, the ones above it **Track 2**, **Track 3** and so on, and any track holds any kind of clip. The preview draws every clip at the playhead that has a picture (every kind but audio), stacked from the bottom track up, each placed by its own position, size and angle, and every clip plays together on one clock. The preview, play bar, toolbar and tracks sit on the left, and the selected clip's properties sit in the panel on the right.

| Control or action | Result |
| --- | --- |
| The toolbar | One row of icon buttons whose names show on hover, followed by the shortcut where there is one: **Add media**, **Add web animation**, **Add text**, **Undo**, **Redo**, **Split**, **Duplicate**, **Delete** on the left, and the three switches and the **Zoom** slider at the right end. When the toolbar is too narrow, its rightmost controls move in order into the **More** menu (three dots) at its end, where each shows its icon, name and shortcut; they come back as the toolbar widens. |
| **Add media** | Open the material dialog: choose **Project media** or **Local upload**, and **Video**, **Image** or **Audio** for the kind. The Project list shows the Project's registered files of that kind, an image with its width and height, a video or audio with its length; **Load more** reads the next page. For a local file press **Choose video**, **Choose image** or **Choose audio**. |
| **Track** and **Start frame**, then **Add to Timeline** | Confirm the track and whole-frame position and add the clip (on the main track with **Main track magnet** on, the start chooses where the clip is inserted and the main track stays end to end). A video or audio runs its whole file, an image a set length its edges can stretch. The track starts at the selected clip's track or the main track, the start at the sequence end, and each addition creates an independent clip. |
| A local file | Placed at once as a dashed clip named after the file; the dialog closes and the file uploads in the background while the Space tab shows a spinner. The clip reads **Uploading** with its progress, then **Processing** once the file has been sent, and becomes a video, image or audio clip, by what the file turned out to be, for everyone in the Space. Once the file has been sent the upload finishes even if the uploader closes the page. A failed upload turns the clip red and reads **Upload failed**, and on the uploader's page its properties offer **Retry** when sending the same file again can help. |
| **Add text** | Place a new text reading **Default text** at the playhead for a set length, on the lowest track above **Main track** that is free there and above every clip drawn there, or on a new top track. The new text is selected with the cursor in its **Text** box. The preview draws its lines centred in the frame, then places it by its position, size and angle. |
| Click a clip | Select it; the right panel shows its **Track**, **Start frame**, **In point (frames)** (video, audio and web animation copies) and **Duration (frames)**, then its file's length in frames at the Timeline's frame rate, or **Any length** for an image or text, or, for a web animation copy, the request it came from. Type a whole frame and press Enter or leave the field to apply it. A text also shows **Text**, applied when you leave the box, and **Size (px)**. A video or audio also shows **Volume**, from 0% to 398%, applied when you let go, and **Mute**. Every clip but audio and a clip still uploading also shows **Position and size**: **X (px)** and **Y (px)** in pixels of the Timeline's frame, **Width scale (%)** and **Height scale (%)** from 1 to 10000, **Rotation (°)** and the **Lock ratio** switch, on by default, which makes a change to one scale change the other in proportion. For a clip away from the playhead the group reads **This clip is not at the current frame.** |
| Click a layer in the preview | Select its clip, the topmost one under the pointer; clicking where no layer is clears the selection. The selected layer gets a box with handles: drag inside it to move it, drag a square corner to scale it in proportion, drag a round handle in the middle of an edge to stretch that side, and drag the round handle above it to rotate it around its centre. With **Auto snap** on, its edges and centre lines snap to the frame's edges and centre lines and a guide line shows. Each release is one undo step, and Esc cancels a drag. Viewers cannot select or move layers in the preview. |
| Drag a clip | Move it in time, onto another track, or into the dashed row above the top track to create a new track. Drag the edges of the selected clip to trim it: an image or text stretches either way without limit, a video or audio only as far as its file. |
| **Undo**, **Redo**, **Split**, **Duplicate**, **Delete** | Undo or redo your own edits, split the selected clip at the playhead, place a copy right after it, or delete it. |
| The three switches beside **Zoom** | **Main track magnet** keeps main-track clips end to end, **Auto snap** (N) lines dragged edges up with clip edges, the playhead and frame 0, and **Linkage** moves or deletes the clips above a main-track clip, audio included, with it. |
| **Play**, **Pause** and the preview slider | Play the sequence, pause it or select its global frame. Videos, images, text, audio and web animation copies play on one clock, and every video and audio at the playhead is heard at the same time, each at its own volume. The position and each clip's length show as hours:minutes:seconds:frames. While a layer is getting ready (a video or audio loading, an image decoding, a text's fonts loading) the frame holds and small **Buffering…** text shows above the position. A video, image or audio whose file cannot be read is noted at the top right of the preview with its track, such as **Audio could not be read**, with **Retry**; the other layers keep playing, and a retry reloads only that layer. A text whose fonts fail to load is still drawn in a fallback font. When the browser blocks playback with sound, playback pauses and reads **The browser blocked playback with sound. Press play to start.** When the editor is narrow, the play bar narrows in steps: the ratio menu shows only the ratio, then the play button only its icon, then only the current time shows, then no time, then the ratio menu only an icon. |
| The ratio menu at the right end of the play bar | Shows the frame's ratio and size, such as **16:9 · 1920×1080**, and offers 16:9, 9:16, 1:1, 4:3, 4:5, 2:3 and 21:9; a new Timeline starts at 16:9. Choosing one changes the frame for everyone in the Space and is one undo step; the black preview frame takes that shape, and each layer keeps its place relative to the frame, its scale and its rotation. A Timeline whose frame is none of these sizes shows its size with no ratio checked. Viewers see the menu disabled. |
| **Add web animation** | Open a list of the Project's finished web animations, read again each time it opens and grouped by the Space that made them: Motion Spaces first, then ones made in a Timeline before Motion existed, then **Deleted Spaces**. Press a row to place a separate copy at the playhead, on the lowest track above **Main track** that is free there and above every video, image and text there, or on a new top track; the list closes, and opening it again and pressing the same row places another copy. Each copy is edited like a video clip; changing or removing one leaves the other copies and the web animation as they are. A copy placed by a Timeline before Motion existed that is bound to a run which never finished shows dashed while it runs and red once it failed, was cancelled or expired; its properties say why and, when the Project has a Motion Space, offer **Open in Motion**, which opens that run highlighted under **Failed**. |
| Close and reopen the Space from the Space list | Continue from the shared Timeline document. Viewers can inspect and preview it; the edit buttons stay disabled for them, and they see neither **Add web animation** nor **Add text**. |

Keys: Left and Right move the selected clip one frame (Shift one second); on the main track with **Main track magnet** on they swap it with the clip before or after it; with nothing selected they move the playhead; Alt+Up and Alt+Down change its track; Delete or Backspace deletes; Cmd/Ctrl+D duplicates; Cmd/Ctrl+B splits; Cmd/Ctrl+Z undoes and Cmd/Ctrl+Shift+Z or Ctrl+Y redoes; N turns snapping on or off; Esc cancels a drag. While a local file uploads, the uploader's clip properties show its progress. When the server fails an upload, every member's clip properties give the reason; when the file never reached the server, only the uploader's do. A file that has reached the server finishes uploading after the uploader leaves; only when the uploader leaves before the file has been sent does the clip turn grey and read **Unfinished**, and anyone who can edit can delete it. Until an upload finishes the preview shows nothing for its clip, only a note naming its track.

Timeline video export is a planned addition.

## Make web animations in Motion

Motion is under development, and web animation runs only on deployments that enable it. A new Motion Space cannot be made on the web for now: New Project and New Space show no Motion card, and a Timeline offers no way to make one. A Motion Space a Project already has opens from its tab or the Space list and works as described here. A web animation is an animated web page written by a model, played on a clock and exported as video. The shown result fills the Space; every control sits on one floating bar at the bottom as icon buttons named on hover.

| Control or action | Result |
| --- | --- |
| **New** | Open the dialog: **Prompt**, **Engine** (DeepSeek), **Aspect ratio** (16:9, 9:16 or 1:1) and **Duration (seconds)**. **Execute** starts the run; the shown result stays, and the execution list opens on **In progress** with the new run highlighted. A refused run keeps what you typed and shows why. Usage is charged when the run ends. |
| **Executions** | Open the execution list with **Completed**, **In progress** and **Failed** and their counts; the button shows how many runs are in progress. Pressing a row under **Completed** shows it. A row in progress shows its step and, for runs of this Project, **Cancel**; a row under **Failed** (failed, cancelled or expired) shows why and **Run again**, which opens the dialog filled in as before, or **Export again** for a video. Runs made in a Timeline before Motion existed are listed at the end of each tab under **Made in a Timeline before**. |
| Play, the time and the slider | Play the shown result and seek it. Each annotation has a small mark on the slider; hovering a mark shows what it says and pressing it opens it. |
| **Modify** | Describe a change to the shown result, optionally with another aspect ratio or length; the run makes a new result and the shown one stays as it was with its annotations. |
| **Export video** | Render the shown result to a video in this Space; the list opens on **In progress** with the export highlighted. While its export is being made or finished, the button reads **View video**. |
| On a finished video: **Download**, **Put on Canvas**, **View source animation** | Download the video, put it on a chosen Canvas near the middle of its last view (the message's **View** opens that Canvas with the video selected), or show the web animation it renders. On the Canvas, the video node's **Open source animation** brings the Motion Space back on that result. |
| **Add annotation** | Pause at the current time, click the picture to mark a spot or just write, then send. **Annotations** opens the list of this Space's annotations grouped by result and ordered by time; pressing one shows that result at that time with its card, where you can reply, resolve or reopen it. Everyone in the Space sees annotations as they are written. |
| The details button (three dots) | Show the result's name, request, steps, usage and, for a modification, the result it was modified from. |

Viewers can open both panels, play, read annotations and download videos.

## Arrange a 3D scene

Choose **3D** when creating a project or adding a Space. The type picker orders Canvas, Document, 3D and Timeline; Canvas is selected by default. The 3D and Timeline cards carry **DEV**, and a project created with this type starts with a Space named **3D**.

| Control or action | Result |
| --- | --- |
| Left **Add** button | Open the built-in object menu and add a box or figure. |
| Left upload-arrow button | Open **Import model** and choose glTF or GLB files, a folder or a ZIP; the upload appears in the Tasks panel, where any member can place the model in the scene. |
| Left sparkle button | Open **AI generation**: choose Text to 3D or Image to 3D from the mode button at the bottom left, write a prompt or fill the front, left, back and right views from your computer or the Project, adjust the settings and press the round generate button. Turn on **Rig skeleton** to get a model with a skeleton that can be posed; the estimate includes that step. The run appears in the Tasks panel. |
| Click an object; Shift-click more objects | Select objects in the viewport or object list. Click empty scene space to clear the selection. |
| Bottom-centre selection menu | Choose Move, Rotate or Scale and drag the native scene handles; frame, duplicate or delete the selection. Multiple objects scale uniformly. When the scene is too narrow for it and the bottom-right bar side by side, it sits right above that bar. |
| Right **Properties** panel | Edit one object's name, position in metres, rotation in degrees and positive scale. Enter or leaving a field applies the value; Escape cancels its draft. A model with a skeleton adds a **Pose** section: the presets Stand, Sit, Lie down, Walk and Wave for a humanoid character, the **Adjust joints** switch and **Reset pose**. |
| **Appearance** (Properties of a model) | Lists the model's parts; click a part, in the list or on the selected model in the scene, to tint it for you and open its settings. **Matte**, **Glossy**, **Metal**, **Brushed metal**, **Glass** and **Rubber** set its finish at once; **Colour** and **Glow** show their value beside a swatch that opens a colour picker; **Gloss**, **Metallic**, **Opacity**, **Transmission** and **Glow intensity** are sliders. **Image** offers **Choose image** (a picture of the Project, or a PNG, JPEG or WebP from your computer); once there is a picture, **Choose image** becomes **Replace**, and **Remove**, **Tiling**, **Offset** and **Rotation** appear. A picture from your computer uploads while you keep working and its part shows the percentage; the Space cannot be closed while the file is still being sent, and once it is sent the picture lands on its part even if you close the Space. A slider or colour previews while you hold it and is written when you let go. **Reset this part** and **Reset all** put the model's own appearance back. |
| **Adjust joints** | Dots mark the character's joints. Click a dot, or a part of the body, to pick its joint, then drag the rotation rings on it; collaborators see the joint move while you drag. Escape leaves joint adjustment before it closes the panel; choosing Move, Rotate or Scale also leaves it. |
| Padlock beside the panel's X | Lock or unlock selected objects. An Editor can unlock an object another collaborator locked. Copies start unlocked. |
| Bottom-right bar | From left to right: Undo, Redo, Properties, Scene objects, Tasks, Director, the viewfinder button and the minimap switch. Panel buttons toggle the corresponding right floating panel; its X also closes it. The open panel's button shows selected. While imports or generations run, waiting ones included, Tasks shows how many at its top-right corner (99+ past 99) and the Space tab shows its spinner; both clear when they all end. |
| Minimap | Click its top view to navigate your personal viewing camera. It is put away, and its switch unavailable, while the viewfinder is open. |
| Viewfinder button (four frame corners in the bottom-right bar) | Open the viewfinder to take a still of the scene for generation. The scene outside the frame dims, an open right panel closes and is not reopened when the viewfinder closes, the minimap and the left rail are put away, and selecting an object no longer opens its panel by itself. The menu under the frame offers the aspect ratio (Free, 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3; 16:9 by default), the still's size (2048 on the long edge), Cancel and Capture. Drag any corner to resize: square corners keep the ratio, round corners under Free change width and height separately. The view still turns and zooms. Capture takes the frame without the grid, handles, selection outlines or joint dots, and asks you to wait while a model is loading. The frame then holds the still itself, the object toolbar is put away until Reframe, and the menu shows Add to Agent, Add to Canvas, Copy and Reframe. Add to Agent attaches the still to the conversation on screen; Add to Canvas lists every Canvas of the Project (pick one even when there is only one) and places an image node on it whether or not its tab is open, and View in the message opens that Canvas with the node selected; Copy puts a PNG on the clipboard. The viewfinder closes as soon as the still is handed over: in the chat attachments, written as an image node on the Canvas, or on the clipboard. Uploading goes on in the attachments or on the node, which show how it ends. When the still cannot be handed over you stay on it to try again. Click the button again or press Esc to close; on the still, Esc goes back to framing. Viewers cannot use it. |
| Right **Director** panel | Set up the cameras and lights everyone in the Space shares. Under Cameras, the plus saves the current view as a camera; each camera's card shows its live picture, lens and ratio, and a More menu with Properties, Duplicate, Lock and Delete. Click a picture to look through that camera in the viewfinder frame at its own ratio: dragging moves the camera, and Exit camera goes back to your view. Under Lights, the plus adds a directional, point or spot light, up to the scene's limit; each row shows a colour dot, the name, the type and a Cast shadow switch, and clicking its dot, name or type selects the light, outlines it and opens its Name, Color, Intensity, Angle for a spotlight, and Lock. Under Ambient light are a colour and an intensity. A slider or colour previews while you hold it and is written when you let go; Esc while holding drops the change. Viewers can watch the cards and look through cameras. |
| Tasks panel | Lists every member's imports and generations, newest first, with filters. A finished row offers **Place in scene**; a row whose model is in the scene offers **Locate in scene**, which selects every copy and frames them. A failed generation offers **Retry** and **Remove**. A generation asked to rig a skeleton says whether the skeleton was rigged; if only that step failed, the model is still delivered and only the generation is charged. |
| Agents | Ask an online Agent for a 3D model; its card opens the AI generation dialog of the 3D Space in front, filled from the proposal. A local Agent starts the generation at once, which takes credits, and can also build the scene itself: make models with code, place and pose objects, change their look, and set cameras and lights. |
| Annotations | The dimmed annotation button explains on hover that annotations are still under development. |

Collaborators share scene objects. Selection, viewing camera and undo history belong to each user. A Viewer can browse and select. Selecting or dragging an unlocked object allows concurrent editing by other Editors. Switching Spaces keeps the live collaborative document, personal selection and undo history while releasing the hidden viewport; closing the Space tab releases that session. The last viewing camera is stored for the current account, Project and Space in this browser.

Switching Spaces retains unfinished property input; reopen Properties on return to continue. Closing the panel, opening another panel or overlay, or changing the selection ends that input. Opening a header menu transfers keyboard focus to the menu.

<a id="keyboard-shortcuts"></a>
## Keyboard shortcuts

The **?** button next to the bell in the Studio and Project top bars opens the **User manual**, the **Changelog** and **Contact support** (support@breatic.ai), and below them our Discord, X, YouTube, Instagram, GitHub and **Feishu group**; the sign-in pages link the manual and support in their footer. On the canvas, the **Keyboard shortcuts** button at the bottom of the left menu lists every canvas shortcut and gesture for your platform; a Viewer sees only the ones that work for them. Its last row, **When a node is selected**, holds the two switches for the panels a click on a node opens; Viewers do not see it. In a 3D Space, the **Controls** button at the bottom of the left rail describes the 3D controls.

Canvas shortcuts apply when the canvas Space owns keyboard focus, not while typing in chat, a text field or an editor. Editing actions require write permission. Locked items and nodes with running tasks may restrict deletion. Click the canvas before using a canvas shortcut.

### Canvas

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Copy selected nodes | `Cmd+C` | `Ctrl+C` |
| Paste supported clipboard content | `Cmd+V` | `Ctrl+V` |
| Duplicate selected nodes without replacing the clipboard | `Cmd+D` | `Ctrl+D` |
| Undo a canvas edit | `Cmd+Z` | `Ctrl+Z` |
| Redo a canvas edit | `Cmd+Shift+Z` | `Ctrl+Shift+Z` or `Ctrl+Y` |
| Group an eligible selection | `Cmd+G` | `Ctrl+G` |
| Ungroup a selected group | `Cmd+Shift+G` | `Ctrl+Shift+G` |
| Delete eligible selected nodes / edges | `Backspace` or `Delete` | `Backspace` or `Delete` |
| Cancel active reference picking or annotation placement | `Esc` | `Esc` |
| Leave a text node or prompt opened full screen, also while typing in it (an open `@` list closes first) | `Esc` | `Esc` |

Copy/paste can depend on browser clipboard permissions and a secure context; use the trusted HTTPS setup in the LAN guide. `Cmd/Ctrl+A` is **not** a select-all-nodes shortcut: outside editable content, the project suppresses page-wide selection. Use canvas selection gestures instead.

### 3D

These shortcuts apply while the 3D Space owns keyboard focus and a text field is not being edited. Editing actions require write permission; manual object locks constrain shared changes.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Duplicate selected objects | `Cmd+D` | `Ctrl+D` |
| Delete selected objects | `Backspace` or `Delete` | `Backspace` or `Delete` |
| Undo your scene edit | `Cmd+Z` | `Ctrl+Z` |
| Redo your scene edit | `Cmd+Shift+Z` | `Ctrl+Shift+Z` or `Ctrl+Y` |
| Frame the selection | `F` | `F` |
| Cancel or dismiss | `Esc` | `Esc` |

Escape first cancels an active field draft, a held slider or colour, a camera drag or a transform gesture. Subsequent presses close an open panel, then handle an open viewfinder (back to framing from a still, closed while framing), then clear the selection; while you look through a camera, Escape steps the viewfinder back (leaving the camera when framing) before it closes a panel. Blur, hiding the scene or losing write permission cancels an unfinished transform gesture.

### Document editing

These shortcuts act inside the document editor, not on canvas nodes. On macOS, `Option` is the key also labeled `Alt`.

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Bold / italic / underline | `Cmd+B` / `Cmd+I` / `Cmd+U` | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` |
| Strikethrough | `Cmd+Shift+S` | `Ctrl+Shift+S` |
| Inline code | `Cmd+E` | `Ctrl+E` |
| Paragraph | `Cmd+Option+0` | `Ctrl+Alt+0` |
| Heading 1 / 2 / 3 | `Cmd+Option+1` / `2` / `3` | `Ctrl+Alt+1` / `2` / `3` |
| Bulleted list | `Cmd+Shift+8` | `Ctrl+Shift+8` |
| Numbered list | `Cmd+Shift+7` | `Ctrl+Shift+7` |
| To-do list | `Cmd+Shift+9` | `Ctrl+Shift+9` |
| Code block | `Cmd+Option+C` | `Ctrl+Alt+C` |
| Quote | `Cmd+Shift+B` | `Ctrl+Shift+B` |
| Leave a table opened full screen | `Esc` | `Esc` |

### Chat

| Action | Shortcut |
| --- | --- |
| Send the current message | `Enter` |
| Insert a line break | `Shift+Enter` |

Enter used to confirm an active input-method composition does not send the message. Submission still depends on the current input and task state.


<a id="example-from-a-brief-to-a-visual"></a>
## Example: from a brief to a visual

These screenshots from the public coffee-shop tutorial show the document-to-canvas workflow.

1. Write the audience, offer and visual direction in a Document Space.

   ![A coffee-shop brand brief in a Breatic document](images/readme/brief-en.png)

2. Give the agent relevant context, discuss the visual and review its proposal. Choose an available model on the canvas, adjust the prompt and references, and generate the asset.
3. Compare or refine the result, then download the chosen asset for your production.

   <img src="images/readme/result-en.png" alt="A generated coffee-shop poster in a Breatic canvas node" width="360">

This example is a generated image, not a completed video. Results, model availability and costs depend on the configured provider. See the [official tutorials](https://breatic.ai/tutorials) for the full walkthrough.
