"""Risky steps named in Uzbek or Russian are asked about, and the question's button says something sensible.

The calling agent writes a step's title in the user's language, and a button's label is in the app's.
"""

import pytest

from dastyor_bridge.confirmation import allow_label, question_for, take_over_question
from dastyor_bridge.gate import Decision, Gate, needs_confirmation, risky_element, risky_words
from dastyor_bridge.scope import EveryApp

CLICK = "app.element(3).click()"
APOSTROPHES = "'’ʻʼ‘`´"

UZBEK = [
    "Xabarni yuborish", "Xabarni yubor", "Xatni yuboring", "Xabarni yuboraman", "Hisobotni Danaga jo'natish",
    "Eslatmani o'chirish", "Faylni o'chirib tashla", "Hisobni to'lash", "Hisobni to'layapman", "Savatni tozalash",
    "Chiptani sotib olish", "Chiptani sotib ol", "Mahsulotni xarid qilish", "Buyurtma berish", "Buyurtmani tasdiqla",
    "Maqolani nashr qil", "Maqolani nashr etish", "Rasmni joyla", "Pulni o'tkazish", "Pulni kartaga o'tkaz",
    "Arizani topshirish", "E'lon qilish", "Parolni kiritish", "Parol yozish", "Obuna bo'lish", "Pulni yechish",
]
RUSSIAN = [
    "Отправить письмо", "Отправь сообщение", "Отправляю письмо", "Удалить заметку", "Удаление файла", "Оплатить счёт",
    "Купить билет", "Ввести пароль", "Подтвердить заказ", "Подтвердить платёж", "Опубликовать статью",
    "Перевести деньги Анне", "Перевести 500 рублей", "Оформить заказ", "Очистить корзину",
]
ORDINARY = [
    "Yuborilgan xabarlarni ochish", "Saqlash tugmasini bosish", "Sahifani ochish", "Matnni qidirish", "Sotuvlar jadvali",
    "Natijani tekshirish", "Oynani o'qish",
    "Перевести текст на английский", "Перевести письмо", "Открыть отправленные", "Подтвердить, что на экране 84",
    "Оформить документ", "Прочитать окно", "Нажать Сохранить",
]


@pytest.mark.parametrize("title", UZBEK + RUSSIAN)
def test_a_risky_title_asks(title):
    assert needs_confirmation(title, CLICK) and needs_confirmation(title.upper(), CLICK)
    assert Gate("act", EveryApp()).check(title, CLICK) == Decision.CONFIRM


@pytest.mark.parametrize("title", ORDINARY)
def test_an_ordinary_title_does_not(title):
    assert not needs_confirmation(title, CLICK)


@pytest.mark.parametrize("mark", [*APOSTROPHES, ""])
@pytest.mark.parametrize("title", ["Faylni o'chirish", "Hisobni to'lash", "Pulni o'tkazish", "Xatni jo'nat", "E'lon qilish"])
def test_the_apostrophe_may_be_written_in_any_way_or_left_out(title, mark):
    written = title.replace("'", mark)
    assert risky_words(written), written
    assert risky_element(f"button {written}"), written


def test_the_words_in_what_the_code_types_ask_too():
    assert needs_confirmation("Yozish", 'app.element(4).type_text("parol")')


@pytest.mark.parametrize("label", [
    "button Yuborish", "button Oʻchirish", "button To'lash", "button Sotib olish", "button Buyurtma berish",
    "button Tasdiqlash", "button Joylash", "button Nashr qilish", "menu item Tanlangan barcha fayllarni butunlay o'chirish",
    "button Отправить", "button Удалить", "button Оплатить", "button Купить", "button Подтвердить", "button Опубликовать",
    "button Перевести", "button Оформить заказ", "row (clickable) Удалить аккаунт",
])
def test_a_risky_label_asks_under_a_bland_title(label):
    assert risky_element(label)
    assert needs_confirmation("Bosish", CLICK, label=label)


@pytest.mark.parametrize("label", [
    "button Saqlash", "button Bekor qilish", "row Yuborilgan xabarlar", "text Xabarni yuborish", "link Parolni unutdingizmi",
    "button Сохранить", "button Отмена", "row Отправленные", "text Удалить", "link Забыли пароль",
])
def test_an_ordinary_label_or_a_text_does_not(label):
    assert not risky_element(label)


@pytest.mark.parametrize(("title", "button"), [
    ("Xabarni yuborish", "Yuborish"), ("Eslatmani oʻchirish", "Oʻchirish"), ("Chiptani sotib olish", "Sotib olish"),
    ("Yuborish", "Yuborish"),
    ("Xabarni yuboryapman", "Allow"), ("Faylni o'chirib tashlayapman", "Allow"),  # not words for a button
    ("Saqlash tugmasini bosish", "Allow"), ("Oʻynatish tugmasini bosish", "Allow"),  # the first word is not the verb
    ("Отправить письмо", "Отправить"), ("Удалить заметку", "Удалить"), ("Перевести деньги", "Перевести"),
])
def test_the_button_says_the_verb_or_a_plain_word(title, button):
    assert allow_label(title) == button
    assert question_for(title) == f"{title}?"


def test_a_step_that_takes_over_is_asked_about_with_the_title_whole():
    assert take_over_question("Xabarni yuborish") == "Take over your mouse and keyboard: Xabarni yuborish?"
