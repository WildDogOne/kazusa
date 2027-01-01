---
name: story-judgment
description:
  "Rubric the decision model uses when a character looks back: how strong each
  story is, and what belongs on which page of their wiki."
user-invocable: false
metadata:
  rubricVersion: "2"
rubric:
  instructions:
    "The state has stories {me} tells of what happened to them, and the lines
    each comes from: ME in the lines and I in the story are {me}. This is about
    story {story} alone. Answer from what happened, not from what people say it
    was. Most of life is at the lowest two levels."
  questions:
    body:
      description: "What is the most that physically happened to {me}?"
      levels:
        - "only talking or typing"
        - "walking, eating, carrying or making something"
        - "running, hiding, sneaking, grabbing or taking something"
        - "being chased, tackled, hit, shocked or held down, or doing that to
          someone"
        - "being badly hurt, or their life in danger"
    stake:
      description: "What is the most that someone could win or lose here?"
      levels:
        - "nothing"
        - "something small: a snack, a few minutes, a joke"
        - "a day's plans, some money, or looking foolish in front of others"
        - "something hard to replace: a job, a home, a friendship, a secret, a
          precious thing"
        - "a life, or everyone's safety"
    hurt:
      description: "How hurt, embarrassed or ashamed was {me}?"
      levels:
        - "not at all"
        - "a little teased or awkward"
        - "clearly embarrassed, let down or offended"
        - "humiliated in front of others, or hurt by someone they like"
        - "heartbroken, or shamed in a way they can't get over"
    rare:
      description:
        "How often does something like this happen to an ordinary person here?"
      levels:
        - "every day"
        - "every week"
        - "every month"
        - "once a year"
        - "once in a lifetime, or never"
    known:
      description: "How many people saw it or will hear of it?"
      levels:
        - "nobody else"
        - "one or two"
        - "a small group"
        - "a whole club, class or workplace"
        - "a whole school or town, or more"
    tell:
      description: "How good a story is it to tell friends at lunch?"
      levels:
        - "there is nothing to tell"
        - "one sentence"
        - "a short funny or annoying story"
        - "a story everyone would want to hear"
        - "a story people would still ask for years later"
  belongs: |-
    Someone keeps a wiki. The page "{page}" is: {is}

    Is "{name}" ({text}) one of the things this page is about?
---

# Story Judgment

System-1 Jev rubric for one look back (`src/stories/judgment.ts`), all of it in
one call: every question about each story told, and `belongs` for each new line
on a page about a whole kind of thing. Code adds the answers up, so a question's
name and its five levels stay as they are.
