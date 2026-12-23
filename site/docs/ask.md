---
title: Ask
---

Type a question and get an answer from a model on your own computer, with the pages it used beside it. Nothing you type leaves the computer.

![An answer, with the pages it came from](/screenshots/ask.webp)

A sample question, with sample pages.

## Reading an answer

The numbers in an answer are pages. Press one to jump to it, read the passage, or open the full page.

- **“Your books don’t cover this”** means the model is answering from memory. Treat it as a lead to check.
- **A yellow note about numbers** means a figure in the answer isn’t on any of the pages it was given.
- **“The model didn’t say which page it used”** means you should check the pages before relying on it.

Small models get things wrong more often than large ones. The pages are the part to trust.

While it works, you’ll see what it’s doing and for how long. Some models think before they answer. Open **See what it’s thinking** to follow along.

## Your chats

Every chat is saved as you go. **Your chats** lists them, newest first, and you can search, rename or delete them. **Save as a file** gives you a copy to keep or share.

They’re plain files in the `chats` folder of your armory, so they stay on that drive. **Take it** doesn’t copy them, so a drive you make for someone else won’t hold your conversations.

## Ask about a file

Press **Attach a file**, drop files anywhere on the page, or paste a picture. You can attach up to six at a time: PDFs, Word files, pictures, and plain text such as notes, spreadsheets saved as CSV, or code. They’re read on your computer and saved with the chat.

- Files stay attached for your next question, so you can keep asking. Press the × to take one out.
- The answer points at the file with numbers, the same way it does with books. If a figure in the answer isn’t in the file, you’ll see a note.
- A long file is read in part: the opening, and the parts closest to your question. The page tells you when that happens. Ask about something specific to reach the rest.
- While a file is attached your books are left out, except for health questions.

Pictures need a model that can see. If yours can’t, the app offers one that can. Pictures are made smaller first, and the location a phone stores in a photo is dropped.

A photo isn’t enough to judge someone’s health or to tell whether something is safe to eat. The app won’t use a photo to answer a health question, and it says so if you ask about eating something.

Excel files and scanned PDFs can’t be read yet. Save a sheet as CSV, or attach a screenshot of the page.

## Ask about all your papers

If you keep things in [Papers](/docs/papers), choose **My papers** beside **Look in**. Then ask the way you’d ask a person: “When does the car insurance run out?” or “When is Max’s rabies shot due?” You don’t need to know which paper it’s in. The answer says which one it came from, with a link to open it.

- Photos and scans have no words the app can read, so they’re left out, and the page tells you how many. To ask about one, attach it and use a model that can see.
- If nothing matches, it says so. It never fills the gap from the model’s memory.
- It chooses the parts nearest your question, so it can miss something. For anything that matters, open the paper.
- Your papers are read on this computer each time you open the app, and no copy or index is made. What an answer quotes is saved with that chat.

## Settings around the question box

- **Look in** says where answers come from. **My books** is where it starts. **My papers** is for things you keep yourself. **Just the model** is an ordinary chat, though health questions look in your books either way.
- **Think longer first** lets a model that can reason take its time. It’s slower, and better on hard questions.

Shift and Enter starts a new line. **Try again** asks the last question again, with whichever model you’ve picked since.

## Questions about health

These work differently, because a confident wrong answer can hurt someone. The passages from your medical books come first, and the model’s summary comes second. The summary is shown only if it points to a page and every number in it is on those pages. If your books don’t cover the question, there’s no answer at all.

Medical books are reference. They don’t replace a doctor, and if someone may be in danger, call emergency services if you can reach them.

## Questions about pets and farm animals

A medicine that helps a person can kill a dog or a cat. When you ask about a sick animal, the app leaves out the medical books written for people and uses only pages that mention the kind of animal you asked about.

It never gives an amount of medicine for an animal, even if a page has one. The exception is your own paperwork: attach a label or a letter from your vet and it can read the dose back to you. Everything else is for understanding what might be wrong while you find a vet.

## Better answers

- Use the plain name of the thing: “burn”, “solar still”, “frozen pipe”.
- Ask one thing at a time.
- Pack books on the subject. **Someone needs care** adds the medical ones and the vet books, and **You have to keep working** adds programming.
- If you have more than one model, pick one under **Answer with**. Models from an Ollama already running on this computer are listed too.

## How it works

The app takes the main words from your question and searches every book on the drive. It drops pages that share too few of those words, takes the best passage from up to four of the rest, and gives them to the model with your question.

The first question takes longest, because the model has to load. When you close the app, the model and the library reader stop too. In the installed version that happens about ten minutes after the window closes, unless something is downloading.

To look up exact words yourself, use [Search](/docs/search).
