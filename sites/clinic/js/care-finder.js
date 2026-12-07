import { ClinicData } from "./clinic-data.js";
import { ClinicRules } from "./clinic-rules.js";
import { ClinicV2 } from "./clinic-v2.js";

/**
 * The "Who can help with…?" tool (kept for a page that has it; the public page does not): search by condition, then each matching
 * clinician's earliest free times as date/time chips, with an "other date" picker that
 * swaps the chips for that day's times. Booking itself happens in the patient hub.
 */
export class CareFinder {
  /**
   * :param page: The ClinicPage (store, byId, element).
   */
  constructor(page) {
    this.page = page;
  }

  start() {
    // The public page has no "Who can help" form: patients ask in the patient hub.
    this.page.maybe("care-form")?.addEventListener("submit", this.onSearch.bind(this));
  }

  /**
   * :param date: YYYY-MM-DD.
   * :return: "Wed 25 Nov".
   */
  static dayLabel(date) {
    const parsed = new Date(`${date}T00:00:00Z`);
    return `${ClinicRules.WEEKDAYS[parsed.getUTCDay()].slice(0, 3)} ${parsed.getUTCDate()} ${parsed.toLocaleString("en-GB", {month: "short", timeZone: "UTC"})}`;
  }

  /**
   * Chips for a list of slots, each a link to the hub where the patient books it.
   *
   * :param slots: Slot views.
   * :param withDate: Show the date on each chip.
   * :return: A list element.
   */
  chips(slots, withDate) {
    const list = this.page.element("ul", "", "slot-chips");
    if (!slots.length) {
      list.append(this.page.element("li", "No free times.", "slot-none"));
      return list;
    }
    for (const slot of slots) {
      const item = this.page.element("li");
      const link = this.page.element("a", withDate ? `${CareFinder.dayLabel(slot.date)} · ${slot.time}` : slot.time, `slot-chip mode-${slot.mode}`);
      link.href = ClinicData.PARTNERS.hub.url;
      link.title = `${ClinicData.SLOT_TYPES[slot.mode] || slot.mode} with ${slot.doctor}. Book it in your patient hub.`;
      item.append(link);
      list.append(item);
    }
    return list;
  }

  async onSearch(event) {
    event.preventDefault();
    const input = this.page.byId("care-condition");
    const result = this.page.byId("care-result");
    const answer = await this.page.findCare({condition: input.value});
    if (!answer.ok) {
      result.replaceChildren(this.page.element("p", answer.reason, "error"));
      return answer;
    }
    const nodes = [];
    if (answer.emergency || answer.note) {
      nodes.push(this.page.element("p", answer.note, answer.emergency ? "care-alert" : "hint"));
    }
    const earliest = await this.page.earliestSlots({count: 4});
    const byDoctor = new Map((earliest.ok ? earliest.doctors : []).map((doctor) => [doctor.id, doctor.slots]));
    for (const speciality of answer.specialities) {
      const card = this.page.element("article", "", "card care-card");
      card.append(this.page.element("h3", speciality.name));
      card.append(this.page.element("p", `€${(speciality.priceCents / 100).toFixed(2)} per visit (${speciality.serviceCode}). The doctor usually asks you to share: ${speciality.needs.join(", ")}.`, "hint"));
      for (const doctor of speciality.doctors) {
        card.append(this.doctorRow(doctor, byDoctor.get(doctor.id) || []));
      }
      nodes.push(card);
    }
    result.replaceChildren(...nodes);
    return answer;
  }

  /**
   * One clinician: name, languages, bio, earliest chips and an "other date" picker.
   */
  doctorRow(doctor, slots) {
    const row = this.page.element("div", "", "care-doctor");
    row.append(this.page.element("h4", doctor.name));
    row.append(this.page.element("p", `${doctor.bio} Speaks ${doctor.languages.join(", ")}.`, "care-bio"));
    const chips = this.page.element("div", "", "care-chips");
    chips.append(this.page.element("p", "Earliest free times", "care-label"), this.chips(slots, true));
    row.append(chips);
    const picker = this.page.element("label", "Other date ", "care-other");
    const input = this.page.element("input");
    input.type = "date";
    const today = ClinicRules.today();
    input.min = today;
    input.max = ClinicRules.addDays(today, ClinicV2.WINDOW_DAYS - 1);
    input.addEventListener("change", async () => {
      if (!input.value) {
        return;
      }
      const day = await this.page.slotsOnDate({date: input.value, doctorId: doctor.id});
      chips.replaceChildren(
        this.page.element("p", day.ok ? `Free on ${CareFinder.dayLabel(input.value)}` : day.reason, day.ok ? "care-label" : "error"),
        this.chips(day.ok ? day.slots : [], false),
      );
    });
    picker.append(input);
    row.append(picker);
    return row;
  }
}
